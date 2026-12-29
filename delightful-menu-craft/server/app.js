/**
 * app.js — the Express app: the built SPA, the public config, the two public
 * client-preview-link endpoints, and the signed-in JSON API.
 *
 * Every API route calls exactly one function from aws/db/schema.sql. The
 * authorization rules (admin-only, not-on-yourself, holds-the-lock) live in
 * those functions; this layer only authenticates, shapes input and maps errors.
 */
const path = require('path');
const express = require('express');
const { SQLSTATE_STATUS } = require('./db');
const { sniffImage } = require('./uploads');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHARE_TOKEN = /^[A-Za-z0-9_-]{43}$/;      // 32 random bytes, base64url, no padding
const FEEDBACK_ID = /^[1-9][0-9]{0,15}$/;       // bigint identity, within JS safe integers
const MAX_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

const WORKSPACE_ROW_COLUMNS =
  'id, name, version, updated_at, updated_by, created_by, locked_by, locked_by_email, locked_at, data, schema_version';

const badRequest = (res, error) => res.status(400).json({ error });

// Rejects malformed path ids with 400 before they reach SQL.
const uuidParams = (...names) => (req, res, next) => {
  for (const n of names) if (!UUID.test(req.params[n])) return badRequest(res, `Invalid ${n}`);
  next();
};

// Fixed one-minute window per client IP. In memory: correct for a single task.
function rateLimit(limit, windowMs = 60 * 1000) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, windowMs).unref();
  return (req, res, next) => {
    const now = Date.now();
    let h = hits.get(req.ip);
    if (!h || h.resetAt <= now) {
      h = { count: 0, resetAt: now + windowMs };
      hits.set(req.ip, h);
    }
    if (++h.count > limit) {
      res.set('Retry-After', String(Math.ceil((h.resetAt - now) / 1000)));
      return res.status(429).json({ error: 'Too many requests. Try again in a minute.' });
    }
    next();
  };
}

const isInt = (v) => Number.isSafeInteger(v);
const strOrNull = (v) => v === null || v === undefined || typeof v === 'string';
// Optional array whose elements all pass `ok`, with at most `max` of them.
const arrOrNull = (v, ok, max) => v === null || v === undefined || (Array.isArray(v) && v.length <= max && v.every(ok));
const isStr = (v) => typeof v === 'string';

const MAX_FEEDBACK_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * @param {object} o
 * @param {import('pg').Pool} o.pool
 * @param {ReturnType<import('./auth').createAuth>} o.auth
 * @param {ReturnType<import('./uploads').createUploadSigner>} o.uploads
 * @param {string} o.distDir   built SPA (vite build output)
 * @param {object} [o.env]
 * @param {{ get?: number, post?: number, image?: number }} [o.shareRateLimits]  per IP per minute
 */
function createApp({ pool, auth, uploads, distDir, env = process.env, shareRateLimits = {} }) {
  const limits = { get: 60, post: 20, image: 10, ...shareRateLimits };
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);          // one hop: the ALB
  app.set('etag', false);

  const rows = async (sql, params) => (await pool.query(sql, params)).rows;
  const small = express.json({ limit: '16kb' });
  const big = express.json({ limit: '50mb' });

  app.use((req, res, next) => {
    // Share tokens live in the URL: never leak them to other origins.
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Content-Security-Policy', "frame-ancestors 'none'");
    next();
  });

  app.get('/healthz', (req, res) => res.type('text/plain').send('ok'));

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // Browser config — nothing secret.
  app.get('/api/config', (req, res) => res.json({
    appEnv: env.APP_ENV || 'local',
    authMode: auth.mode,
    cognito: auth.mode !== 'cognito' ? null : {
      domain: env.COGNITO_DOMAIN || null,
      clientId: env.COGNITO_CLIENT_ID || null,
      idpName: env.COGNITO_IDP_NAME || null,
    },
  }));

  // ── Client preview links: public, no sign-in, the token is the credential ──
  const shareGetLimit = rateLimit(limits.get);
  const sharePostLimit = rateLimit(limits.post);
  const shareImageLimit = rateLimit(limits.image);
  const shareToken = (req, res, next) => (SHARE_TOKEN.test(req.params.token)
    ? next()
    : res.status(404).json({ error: 'This link has expired or is invalid.' }));

  app.get('/api/share/:token', shareGetLimit, shareToken, async (req, res) => {
    const [row] = await rows(
      'select workspace_name, snapshot, schema_version, expires_at, show_optional_modifiers from public.get_workspace_share($1)',
      [req.params.token],
    );
    if (!row) return res.status(404).json({ error: 'This link has expired or is invalid.' });
    res.json(row);
  });

  // Up to 100 target labels of 200 characters: more than `small` allows.
  const feedbackBody = express.json({ limit: '64kb' });

  app.post('/api/share/:token/feedback', sharePostLimit, shareToken, feedbackBody, async (req, res) => {
    const {
      itemId = null, itemName = null, menuName = null, clientName = null, note,
      targetKind = null, targetIds = null, targetLabels = null, context = null, imageKeys = null, source = null,
    } = req.body || {};
    if (!(itemId === null || isInt(itemId))) return badRequest(res, 'itemId must be an integer or null');
    if (![itemName, menuName, clientName, targetKind, context, source].every(strOrNull)) {
      return badRequest(res, 'itemName, menuName, clientName, targetKind, context and source must be strings or null');
    }
    if (!arrOrNull(targetIds, isInt, 100)) return badRequest(res, 'targetIds must be at most 100 integers');
    if (!arrOrNull(targetLabels, isStr, 100)) return badRequest(res, 'targetLabels must be at most 100 strings');
    if (!arrOrNull(imageKeys, isStr, 5)) return badRequest(res, 'imageKeys must be at most 5 strings');
    if (typeof note !== 'string') return badRequest(res, 'note is required');
    // Kind, target and image rules (including "each image belongs to this share") are in SQL.
    await pool.query(
      'select public.add_share_feedback($1, $2, $3, $4, $5, $6, $7, $8::bigint[], $9::text[], $10, $11::text[], $12)',
      [req.params.token, itemId, itemName, menuName, clientName, note,
        targetKind, targetIds, targetLabels, context, imageKeys, source]);
    res.status(204).end();
  });

  // A client's image for a note: the raw file as the body. Only JPEG, PNG and
  // WebP, proven by the bytes; the key comes from add_share_feedback_image,
  // which also checks the token and the per-share cap before anything reaches S3.
  const imageBody = express.raw({ type: () => true, limit: MAX_FEEDBACK_IMAGE_BYTES });
  app.post('/api/share/:token/images', shareImageLimit, shareToken, imageBody, async (req, res) => {
    const image = sniffImage(req.body);
    if (!image) return badRequest(res, 'Only JPEG, PNG or WebP images are allowed.');
    if (!uploads.canStore) {
      console.error(`share images: uploads are not configured (${uploads.missing.join(', ')})`);
      return res.status(500).json({ error: 'Image uploads are not available.' });
    }
    const [{ key }] = await rows('select public.add_share_feedback_image($1, $2) as key', [req.params.token, image.ext]);
    try {
      await uploads.putFeedbackImage(key, req.body, image.type);
    } catch (e) {
      console.error('share images: S3 upload failed:', e instanceof Error ? e.message : 'Unknown error');
      await pool.query('select public.remove_share_feedback_image($1, $2)', [req.params.token, key]).catch(() => {});
      return res.status(500).json({ error: 'Could not store the image. Please try again.' });
    }
    res.status(201).json({ key, url: uploads.publicUrl(key) });
  });

  // ── Everything else under /api needs a verified Entra identity ────────────
  const api = express.Router();
  api.use(async (req, res, next) => {
    const ident = await auth.fromRequest(req);
    if (!ident) return res.status(401).json({ error: 'Not signed in.' });
    // Called on every request (never cached) so a removed user or a changed
    // role takes effect at once; sign_in rejects non-aioapp.com emails (42501).
    const [user] = await rows('select id, email, role from public.sign_in($1, $2)', [ident.sub, ident.email]);
    if (!user) return res.status(403).json({ error: 'No access.' });
    req.user = user;
    next();
  });

  api.get('/me', (req, res) => res.json(req.user));

  // Workspaces
  api.get('/workspaces', async (req, res) => {
    res.json(await rows('select * from public.list_workspaces()'));
  });

  api.post('/workspaces', big, async (req, res) => {
    const { name, data = null, schemaVersion } = req.body || {};
    if (typeof name !== 'string') return badRequest(res, 'name is required');
    if (!isInt(schemaVersion)) return badRequest(res, 'schemaVersion must be an integer');
    const [row] = await rows('select * from public.create_workspace($1, $2, $3::jsonb, $4)',
      [req.user.id, name, data === null ? null : JSON.stringify(data), schemaVersion]);
    res.status(201).json(row);
  });

  api.get('/workspaces/:id', uuidParams('id'), async (req, res) => {
    const [row] = await rows(`select ${WORKSPACE_ROW_COLUMNS} from public.get_workspace($1)`, [req.params.id]);
    if (!row) return res.status(404).json({ error: 'Workspace not found' });
    res.json(row);
  });

  api.patch('/workspaces/:id', uuidParams('id'), small, async (req, res) => {
    const { name } = req.body || {};
    if (typeof name !== 'string') return badRequest(res, 'name is required');
    await pool.query('select public.rename_workspace($1, $2, $3)', [req.user.id, req.params.id, name]);
    res.status(204).end();
  });

  api.delete('/workspaces/:id', uuidParams('id'), async (req, res) => {
    await pool.query('select public.delete_workspace($1, $2)', [req.user.id, req.params.id]);
    res.status(204).end();
  });

  api.put('/workspaces/:id/data', uuidParams('id'), big, async (req, res) => {
    const body = req.body || {};
    if (!isInt(body.expectedVersion)) return badRequest(res, 'expectedVersion must be an integer');
    if (!isInt(body.schemaVersion)) return badRequest(res, 'schemaVersion must be an integer');
    if (body.data === undefined) return badRequest(res, 'data is required');
    const [r] = await rows('select outcome, version from public.save_workspace($1, $2, $3, $4::jsonb, $5)',
      [req.user.id, req.params.id, body.expectedVersion, JSON.stringify(body.data), body.schemaVersion]);
    res.json(r.outcome === 'saved' ? { outcome: 'saved', version: r.version } : { outcome: r.outcome });
  });

  api.get('/workspaces/:id/version', uuidParams('id'), async (req, res) => {
    const [r] = await rows('select public.get_workspace_version($1) as version', [req.params.id]);
    if (r.version === null) return res.status(404).json({ error: 'Workspace not found' });
    res.json({ version: r.version });
  });

  // Edit lock
  api.get('/workspaces/:id/lock', uuidParams('id'), async (req, res) => {
    const [row] = await rows('select * from public.get_lock_state($1)', [req.params.id]);
    res.json(row ?? null);
  });

  api.post('/workspaces/:id/lock/claim', uuidParams('id'), small, async (req, res) => {
    const { staleAfterMs } = req.body || {};
    let r;
    if (staleAfterMs === undefined || staleAfterMs === null) {
      [r] = await rows('select public.claim_workspace_lock($1, $2) as won', [req.user.id, req.params.id]);
    } else {
      if (typeof staleAfterMs !== 'number' || !Number.isFinite(staleAfterMs)
          || staleAfterMs < 0 || staleAfterMs > MAX_STALE_AFTER_MS) {
        return badRequest(res, 'staleAfterMs must be a number of milliseconds');
      }
      [r] = await rows("select public.claim_workspace_lock($1, $2, $3::float8 * interval '1 millisecond') as won",
        [req.user.id, req.params.id, staleAfterMs]);
    }
    res.json({ won: r.won === true });
  });

  const lockAction = (route, fn) => api.post(`/workspaces/:id/lock/${route}`, uuidParams('id'), async (req, res) => {
    await pool.query(`select public.${fn}($1, $2)`, [req.user.id, req.params.id]);
    res.status(204).end();
  });
  lockAction('release', 'release_workspace_lock');
  lockAction('heartbeat', 'heartbeat_workspace_lock');
  lockAction('force-request', 'request_force_takeover');
  lockAction('force-claim', 'force_claim_workspace_lock');

  // Team
  api.get('/profiles', async (req, res) => {
    res.json(await rows('select * from public.list_profiles()'));
  });

  api.put('/profiles/:userId/role', uuidParams('userId'), small, async (req, res) => {
    const { role } = req.body || {};
    await pool.query('select public.set_user_role($1, $2, $3)',
      [req.user.id, req.params.userId, typeof role === 'string' ? role : null]);
    res.status(204).end();
  });

  api.delete('/profiles/:userId', uuidParams('userId'), async (req, res) => {
    await pool.query('select public.remove_user($1, $2)', [req.user.id, req.params.userId]);
    res.status(204).end();
  });

  // Client preview links (team side)
  api.post('/workspaces/:id/shares', uuidParams('id'), small, async (req, res) => {
    const { showOptionalModifiers = false } = req.body ?? {};
    if (typeof showOptionalModifiers !== 'boolean') return badRequest(res, 'showOptionalModifiers must be true or false');
    const [row] = await rows('select * from public.create_workspace_share($1, $2, $3)', [
      req.user.id, req.params.id, showOptionalModifiers,
    ]);
    res.status(201).json(row);
  });

  api.get('/workspaces/:id/shares', uuidParams('id'), async (req, res) => {
    res.json(await rows('select * from public.list_workspace_shares($1, $2)', [req.user.id, req.params.id]));
  });

  api.post('/shares/:shareId/revoke', uuidParams('shareId'), async (req, res) => {
    await pool.query('select public.revoke_workspace_share($1, $2)', [req.user.id, req.params.shareId]);
    res.status(204).end();
  });

  api.get('/workspaces/:id/feedback', uuidParams('id'), async (req, res) => {
    const list = await rows('select * from public.list_share_feedback($1, $2)', [req.user.id, req.params.id]);
    res.json(list.map((f) => ({ ...f, image_urls: f.image_keys.map((k) => uploads.publicUrl(k)).filter(Boolean) })));
  });

  api.put('/feedback/:id/resolved', small, async (req, res) => {
    if (!FEEDBACK_ID.test(req.params.id)) return badRequest(res, 'Invalid id');
    const { resolved } = req.body || {};
    if (typeof resolved !== 'boolean') return badRequest(res, 'resolved must be true or false');
    await pool.query('select public.set_share_feedback_resolved($1, $2, $3)', [req.user.id, req.params.id, resolved]);
    res.status(204).end();
  });

  // Image uploads (presigned S3 PUT)
  api.post('/uploads/sign', small, (req, res) => uploads.handle(req, res));

  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // ── The SPA ───────────────────────────────────────────────────────────────
  const indexFile = path.join(distDir, 'index.html');
  // Vite's hashed bundles: safe to cache forever. A missing one is a 404, not index.html.
  app.use('/assets', express.static(path.join(distDir, 'assets'), {
    immutable: true, maxAge: '1y', index: false, fallthrough: false,
  }));
  // Other files in dist/ (favicon, robots.txt, ...): revalidate every time.
  app.use(express.static(distDir, {
    index: false,
    setHeaders: (res) => res.set('Cache-Control', 'no-cache'),
  }));
  // Every other GET is a client-side route (/workspaces, /team, /login, /share/:token).
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    res.set('Cache-Control', 'no-cache');
    res.sendFile(indexFile, (err) => err && next(err));
  });

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const sqlStatus = typeof err.code === 'string' ? SQLSTATE_STATUS[err.code] : undefined;
    if (sqlStatus) return res.status(sqlStatus).json({ error: err.message });
    // Body-parser (bad JSON, too large) and static-file errors carry a safe 4xx.
    if (err.expose && err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: err.message });
    // A missing static file: its message holds the server's file path.
    if (err.status === 404) return res.status(404).json({ error: 'Not found' });
    console.error(`${req.method} ${req.path} failed:`, err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

module.exports = { createApp };
