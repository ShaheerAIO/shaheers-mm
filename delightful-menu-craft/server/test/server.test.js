// The API against a real Postgres, connected as a login that holds only the
// menu_api role (EXECUTE on the schema's functions, no table access).
//
//   docker run -d --rm --name mm-test-pg -e POSTGRES_PASSWORD=dev -p 127.0.0.1:5434:5432 postgres:16
//   TEST_DATABASE_URL=postgres://postgres:dev@127.0.0.1:5434/postgres npm test
//
// TEST_DATABASE_URL must be a superuser/owner connection to a throwaway server:
// the suite creates (and drops) its own database and an API login role.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');

const { createApp } = require('../app');
const { createAuth } = require('../auth');
const { createPool } = require('../db');
const { createUploadSigner, sniffImage } = require('../uploads');

const SCHEMA = path.join(__dirname, '..', '..', 'aws', 'db', 'schema.sql');
const OWNER_URL = process.env.TEST_DATABASE_URL;

const tok = (email) => 'dev:' + Buffer.from(JSON.stringify({ email })).toString('base64url');
const ADMIN = 'admin@aioapp.com';
const MEMBER = 'member@aioapp.com';
const OTHER = 'other@aioapp.com';
const UPLOAD_ENV = {
  S3_BUCKET: 'aio-assets-internal',
  AWS_REGION: 'us-west-2',
  ASSET_PUBLIC_BASE_URL: 'https://aio-assets.internal.dev.aioapp.com/',
};

function makeDist() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-dist-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>spa</title>');
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'assets', 'index-abc123.js'), 'console.log(1)');
  return dir;
}

// Start an app on a random port; returns { base, call, close }.
async function serve(opts) {
  const server = createApp(opts).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, url, { as, body, raw, bytes, headers = {} } = {}) {
    const h = { ...headers };
    if (as) h.Authorization = `Bearer ${tok(as)}`;
    let payload;
    if (bytes !== undefined) payload = bytes;
    else if (raw !== undefined) { payload = raw; h['Content-Type'] = 'application/json'; }
    else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    const res = await fetch(base + url, { method, headers: h, body: payload });
    const text = await res.text();
    let json;
    try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
    return { status: res.status, headers: res.headers, text, json };
  }
  return { base, call, close: () => new Promise((r) => server.close(r)) };
}

describe('auth.js', () => {
  it('refuses AUTH_MODE=dev with NODE_ENV=production', () => {
    assert.throws(() => createAuth({ AUTH_MODE: 'dev', NODE_ENV: 'production' }), /not allowed/);
  });
  it('cognito mode needs its settings', () => {
    assert.throws(() => createAuth({}), /COGNITO_USER_POOL_ID is not set/);
  });
  it('off refuses everyone; dev accepts only dev: tokens', async () => {
    assert.equal(await createAuth({ AUTH_MODE: 'off' }).verify(tok(MEMBER)), null);
    const dev = createAuth({ AUTH_MODE: 'dev' });
    assert.deepEqual(await dev.verify(tok('Member@AIOapp.com')), { sub: 'dev-member@aioapp.com', email: 'Member@AIOapp.com' });
    assert.equal(await dev.verify('eyJhbGciOi.fake.jwt'), null);
    assert.equal(await dev.verify('dev:not-json'), null);
  });
});

describe('API against Postgres', { skip: !OWNER_URL && 'TEST_DATABASE_URL is not set' }, () => {
  const dbName = `mm_test_${crypto.randomBytes(4).toString('hex')}`;
  const apiUser = 'mm_api_test';
  const apiPassword = crypto.randomBytes(12).toString('hex');
  let owner;        // superuser connection to the test database
  let pool;         // the app's pool, as the menu_api login
  let app;
  let distDir;
  const ids = {};

  before(async () => {
    const admin = new Client({ connectionString: OWNER_URL });
    await admin.connect();
    await admin.query(`create database ${dbName}`);
    await admin.query(`do $$ begin
        if not exists (select 1 from pg_roles where rolname = '${apiUser}') then
          create role ${apiUser} login;
        end if; end $$`);
    await admin.query(`alter role ${apiUser} with login password '${apiPassword}'`);
    await admin.end();

    const ownerUrl = new URL(OWNER_URL);
    ownerUrl.pathname = '/' + dbName;
    owner = new Client({ connectionString: ownerUrl.toString() });
    await owner.connect();
    await owner.query(fs.readFileSync(SCHEMA, 'utf8'));
    await owner.query(`grant menu_api to ${apiUser}`);

    const apiUrl = new URL(ownerUrl);
    apiUrl.username = apiUser;
    apiUrl.password = apiPassword;
    pool = createPool({ DATABASE_URL: apiUrl.toString() });

    process.env.AWS_ACCESS_KEY_ID = 'AKIATESTTESTTESTTEST';
    process.env.AWS_SECRET_ACCESS_KEY = 'test-secret-not-real';
    distDir = makeDist();
    app = await serve({
      pool,
      auth: createAuth({ AUTH_MODE: 'dev' }),
      uploads: createUploadSigner(UPLOAD_ENV),
      distDir,
      env: { APP_ENV: 'local' },
      // The limits themselves are tested on a separate server.
      shareRateLimits: { get: 1000, post: 1000 },
    });
  });

  after(async () => {
    await app?.close();
    await pool?.end();
    await owner?.end();
    if (OWNER_URL) {
      const admin = new Client({ connectionString: OWNER_URL });
      await admin.connect();
      await admin.query(`drop database if exists ${dbName} with (force)`);
      await admin.end();
    }
  });

  it('the app login has no table access, only the functions', async () => {
    await assert.rejects(pool.query('select * from public.workspaces'), (e) => e.code === '42501');
    await assert.rejects(pool.query('select * from public.users'), (e) => e.code === '42501');
    const { rows } = await pool.query('select count(*)::int as n from public.list_workspaces()');
    assert.equal(rows[0].n, 0);
  });

  it('serves health, config and security headers', async () => {
    const h = await app.call('GET', '/healthz');
    assert.equal(h.status, 200);
    assert.equal(h.text, 'ok');
    assert.equal(h.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(h.headers.get('x-frame-options'), 'DENY');
    assert.equal(h.headers.get('content-security-policy'), "frame-ancestors 'none'");

    const c = await app.call('GET', '/api/config');
    assert.equal(c.status, 200);
    assert.deepEqual(c.json, { appEnv: 'local', authMode: 'dev', cognito: null });
  });

  it('cognito config is exposed when AUTH_MODE=cognito', async () => {
    const env = { COGNITO_USER_POOL_ID: 'us-west-2_abcdefghi', COGNITO_CLIENT_ID: 'client123', COGNITO_IDP_NAME: 'AIOEntra', COGNITO_DOMAIN: 'auth.example.com', APP_ENV: 'production' };
    const s = await serve({ pool, auth: createAuth(env), uploads: createUploadSigner({}), distDir, env });
    try {
      const c = await s.call('GET', '/api/config');
      assert.deepEqual(c.json, { appEnv: 'production', authMode: 'cognito', cognito: { domain: 'auth.example.com', clientId: 'client123', idpName: 'AIOEntra' } });
      // A token that isn't a valid Cognito JWT is a 401, not a crash.
      const r = await s.call('GET', '/api/me', { headers: { Authorization: 'Bearer abc.def.ghi' } });
      assert.equal(r.status, 401);
    } finally {
      await s.close();
    }
  });

  it('protected routes are 401 without a valid token', async () => {
    const routes = [
      ['GET', '/api/me'], ['GET', '/api/workspaces'], ['POST', '/api/workspaces'],
      ['GET', '/api/profiles'], ['POST', '/api/uploads/sign'],
      ['PUT', '/api/feedback/1/resolved'], ['POST', '/api/shares/00000000-0000-0000-0000-000000000000/revoke'],
    ];
    for (const [m, u] of routes) {
      const r = await app.call(m, u);
      assert.equal(r.status, 401, `${m} ${u}`);
      assert.equal(typeof r.json.error, 'string');
      const bad = await app.call(m, u, { headers: { Authorization: 'Bearer nope' } });
      assert.equal(bad.status, 401, `${m} ${u} with a bad token`);
    }
  });

  it('non-aioapp.com accounts get 403', async () => {
    const r = await app.call('GET', '/api/me', { as: 'someone@gmail.com' });
    assert.equal(r.status, 403);
    assert.match(r.json.error, /aioapp\.com/);
  });

  it('GET /api/me provisions a member', async () => {
    for (const email of [ADMIN, MEMBER, OTHER]) {
      const r = await app.call('GET', '/api/me', { as: email });
      assert.equal(r.status, 200);
      assert.deepEqual(Object.keys(r.json).sort(), ['email', 'id', 'role']);
      assert.equal(r.json.email, email);
      assert.equal(r.json.role, 'member');
      ids[email] = r.json.id;
    }
    await owner.query(`update public.profiles set role = 'admin' where email = $1`, [ADMIN]);
    const r = await app.call('GET', '/api/me', { as: ADMIN });
    assert.equal(r.json.role, 'admin');
  });

  it('workspace create / open / claim / save / conflict / not_editor', async () => {
    const created = await app.call('POST', '/api/workspaces', { as: MEMBER, body: { name: ' Lunch ', data: { menus: [1] }, schemaVersion: 15 } });
    assert.equal(created.status, 201);
    assert.deepEqual(Object.keys(created.json).sort(), ['created_by', 'id', 'locked_at', 'locked_by', 'locked_by_email', 'name', 'updated_at', 'updated_by', 'version']);
    assert.equal(created.json.name, 'Lunch');
    assert.equal(created.json.version, 1);
    assert.equal(typeof created.json.version, 'number');
    assert.equal(created.json.created_by, ids[MEMBER]);
    const id = created.json.id;
    ids.workspace = id;

    const empty = await app.call('POST', '/api/workspaces', { as: MEMBER, body: { name: '  ', data: {}, schemaVersion: 15 } });
    assert.equal(empty.status, 400);
    assert.equal(empty.json.error, 'Name cannot be empty');
    assert.equal((await app.call('POST', '/api/workspaces', { as: MEMBER, body: { name: 'x', schemaVersion: '15' } })).status, 400);

    const list = await app.call('GET', '/api/workspaces', { as: OTHER });
    assert.equal(list.status, 200);
    assert.equal(list.json.length, 1);
    assert.equal(list.json[0].id, id);

    const open = await app.call('GET', `/api/workspaces/${id}`, { as: MEMBER });
    assert.equal(open.status, 200);
    assert.deepEqual(Object.keys(open.json).sort(), ['created_by', 'data', 'id', 'locked_at', 'locked_by', 'locked_by_email', 'name', 'schema_version', 'updated_at', 'updated_by', 'version']);
    assert.deepEqual(open.json.data, { menus: [1] });
    assert.equal(open.json.schema_version, 15);

    assert.equal((await app.call('GET', `/api/workspaces/${crypto.randomUUID()}`, { as: MEMBER })).status, 404);
    assert.equal((await app.call('GET', `/api/workspaces/${crypto.randomUUID()}/version`, { as: MEMBER })).status, 404);

    // Nobody holds the lock yet.
    let lock = await app.call('GET', `/api/workspaces/${id}/lock`, { as: MEMBER });
    assert.equal(lock.status, 200);
    assert.deepEqual(lock.json, { locked_by: null, locked_by_email: null, locked_at: null, force_takeover_by: null });
    const noLock = await app.call('GET', `/api/workspaces/${crypto.randomUUID()}/lock`, { as: MEMBER });
    assert.equal(noLock.status, 200);
    assert.equal(noLock.text, 'null');

    // Saving without the lock is refused.
    let save = await app.call('PUT', `/api/workspaces/${id}/data`, { as: MEMBER, body: { expectedVersion: 1, data: { a: 1 }, schemaVersion: 15 } });
    assert.deepEqual(save.json, { outcome: 'not_editor' });

    const claim = await app.call('POST', `/api/workspaces/${id}/lock/claim`, { as: MEMBER, body: { staleAfterMs: 90000 } });
    assert.deepEqual(claim.json, { won: true });
    lock = await app.call('GET', `/api/workspaces/${id}/lock`, { as: OTHER });
    assert.equal(lock.json.locked_by, ids[MEMBER]);
    assert.equal(lock.json.locked_by_email, MEMBER);

    const lost = await app.call('POST', `/api/workspaces/${id}/lock/claim`, { as: OTHER, body: { staleAfterMs: 90000 } });
    assert.deepEqual(lost.json, { won: false });
    assert.equal((await app.call('POST', `/api/workspaces/${id}/lock/claim`, { as: OTHER, body: { staleAfterMs: 'soon' } })).status, 400);

    // A big payload (over the 16kb default) is accepted on save.
    const bigData = { blob: 'x'.repeat(200 * 1024) };
    save = await app.call('PUT', `/api/workspaces/${id}/data`, { as: MEMBER, body: { expectedVersion: 1, data: bigData, schemaVersion: 15 } });
    assert.equal(save.status, 200);
    assert.deepEqual(save.json, { outcome: 'saved', version: 2 });

    save = await app.call('PUT', `/api/workspaces/${id}/data`, { as: MEMBER, body: { expectedVersion: 1, data: { a: 1 }, schemaVersion: 15 } });
    assert.deepEqual(save.json, { outcome: 'conflict' });

    save = await app.call('PUT', `/api/workspaces/${id}/data`, { as: OTHER, body: { expectedVersion: 2, data: { a: 1 }, schemaVersion: 15 } });
    assert.deepEqual(save.json, { outcome: 'not_editor' });

    assert.equal((await app.call('PUT', `/api/workspaces/${id}/data`, { as: MEMBER, body: { expectedVersion: '2', data: {}, schemaVersion: 15 } })).status, 400);

    const v = await app.call('GET', `/api/workspaces/${id}/version`, { as: OTHER });
    assert.deepEqual(v.json, { version: 2 });

    assert.equal((await app.call('POST', `/api/workspaces/${id}/lock/heartbeat`, { as: MEMBER })).status, 204);
    assert.equal((await app.call('PATCH', `/api/workspaces/${id}`, { as: MEMBER, body: { name: 'Dinner' } })).status, 204);
    assert.equal((await app.call('PATCH', `/api/workspaces/${id}`, { as: MEMBER, body: { name: '' } })).status, 400);
    assert.equal((await app.call('PATCH', `/api/workspaces/${crypto.randomUUID()}`, { as: MEMBER, body: { name: 'x' } })).status, 404);
    assert.equal((await app.call('POST', `/api/workspaces/${id}/lock/release`, { as: MEMBER })).status, 204);
    lock = await app.call('GET', `/api/workspaces/${id}/lock`, { as: MEMBER });
    assert.equal(lock.json.locked_by, null);

    // Claim with the schema's default staleness.
    assert.deepEqual((await app.call('POST', `/api/workspaces/${id}/lock/claim`, { as: OTHER })).json, { won: true });
  });

  it('admin-only routes are 403 for members and work for admins', async () => {
    const id = ids.workspace;
    for (const route of ['force-request', 'force-claim']) {
      const r = await app.call('POST', `/api/workspaces/${id}/lock/${route}`, { as: MEMBER });
      assert.equal(r.status, 403, route);
      assert.equal(r.json.error, 'Admins only.');
    }
    assert.equal((await app.call('PUT', `/api/profiles/${ids[OTHER]}/role`, { as: MEMBER, body: { role: 'admin' } })).status, 403);
    assert.equal((await app.call('DELETE', `/api/profiles/${ids[OTHER]}`, { as: MEMBER })).status, 403);

    assert.equal((await app.call('POST', `/api/workspaces/${id}/lock/force-request`, { as: ADMIN })).status, 204);
    let lock = await app.call('GET', `/api/workspaces/${id}/lock`, { as: ADMIN });
    assert.equal(lock.json.force_takeover_by, ids[ADMIN]);
    assert.equal((await app.call('POST', `/api/workspaces/${id}/lock/force-claim`, { as: ADMIN })).status, 204);
    lock = await app.call('GET', `/api/workspaces/${id}/lock`, { as: ADMIN });
    assert.equal(lock.json.locked_by, ids[ADMIN]);
    assert.equal((await app.call('POST', `/api/workspaces/${crypto.randomUUID()}/lock/force-claim`, { as: ADMIN })).status, 404);

    const profiles = await app.call('GET', '/api/profiles', { as: MEMBER });
    assert.equal(profiles.status, 200);
    assert.deepEqual(Object.keys(profiles.json[0]).sort(), ['created_at', 'email', 'id', 'role']);
    assert.equal(profiles.json.length, 3);

    assert.equal((await app.call('PUT', `/api/profiles/${ids[ADMIN]}/role`, { as: ADMIN, body: { role: 'member' } })).status, 400);
    assert.equal((await app.call('PUT', `/api/profiles/${ids[OTHER]}/role`, { as: ADMIN, body: { role: 'owner' } })).status, 400);
    assert.equal((await app.call('PUT', `/api/profiles/${crypto.randomUUID()}/role`, { as: ADMIN, body: { role: 'admin' } })).status, 404);
    assert.equal((await app.call('PUT', `/api/profiles/${ids[OTHER]}/role`, { as: ADMIN, body: { role: 'admin' } })).status, 204);
    assert.equal((await app.call('GET', '/api/me', { as: OTHER })).json.role, 'admin');
    assert.equal((await app.call('PUT', `/api/profiles/${ids[OTHER]}/role`, { as: ADMIN, body: { role: 'member' } })).status, 204);
  });

  it('share create → public GET with no auth → feedback → revoke → 404', async () => {
    const id = ids.workspace;
    const created = await app.call('POST', `/api/workspaces/${id}/shares`, { as: MEMBER, body: { showOptionalModifiers: true } });
    assert.equal(created.status, 201);
    assert.deepEqual(Object.keys(created.json).sort(), ['created_at', 'expires_at', 'id', 'revoked_at', 'show_optional_modifiers', 'token', 'workspace_id', 'workspace_name']);
    assert.match(created.json.token, /^[A-Za-z0-9_-]{43}$/);
    const { token, id: shareId } = created.json;
    assert.equal((await app.call('POST', `/api/workspaces/${crypto.randomUUID()}/shares`, { as: MEMBER })).status, 404);

    const list = await app.call('GET', `/api/workspaces/${id}/shares`, { as: OTHER });
    assert.equal(list.json.length, 1);
    assert.equal(list.json[0].token, token);

    const snap = await app.call('GET', `/api/share/${token}`);
    assert.equal(snap.status, 200);
    assert.equal(snap.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Object.keys(snap.json).sort(), ['expires_at', 'schema_version', 'show_optional_modifiers', 'snapshot', 'workspace_name']);
    assert.equal(snap.json.workspace_name, 'Dinner');
    assert.equal(snap.json.show_optional_modifiers, true);
    assert.equal((await app.call('POST', `/api/workspaces/${id}/shares`, { as: MEMBER, body: { showOptionalModifiers: 'yes' } })).status, 400);
    assert.equal(snap.json.snapshot.blob.length, 200 * 1024);

    const fb = await app.call('POST', `/api/share/${token}/feedback`, {
      body: { itemId: 9007199254740991, itemName: 'Burger', menuName: 'Main', clientName: 'Pat', note: '  Too salty  ' },
    });
    assert.equal(fb.status, 204);
    assert.equal((await app.call('POST', `/api/share/${token}/feedback`, { body: { itemId: null, itemName: null, menuName: null, clientName: null, note: 'General' } })).status, 204);

    const feedback = await app.call('GET', `/api/workspaces/${id}/feedback`, { as: MEMBER });
    assert.equal(feedback.status, 200);
    assert.equal(feedback.json.length, 2);
    const salty = feedback.json.find((f) => f.note === 'Too salty');
    assert.deepEqual(Object.keys(salty).sort(), [
      'client_name', 'context', 'created_at', 'id', 'image_keys', 'image_urls', 'item_id', 'item_name', 'menu_name',
      'note', 'resolved_at', 'share_id', 'source', 'target_ids', 'target_kind', 'target_labels', 'workspace_id']);
    assert.equal(salty.item_id, 9007199254740991);
    assert.equal(salty.target_kind, 'item');
    assert.deepEqual(salty.target_ids, [9007199254740991]);
    assert.deepEqual(salty.target_labels, ['Burger']);
    assert.deepEqual(salty.image_urls, []);
    assert.equal(typeof salty.id, 'number');
    assert.equal(salty.share_id, shareId);

    assert.equal((await app.call('PUT', `/api/feedback/${salty.id}/resolved`, { as: MEMBER, body: { resolved: true } })).status, 204);
    let again = await app.call('GET', `/api/workspaces/${id}/feedback`, { as: MEMBER });
    assert.notEqual(again.json.find((f) => f.id === salty.id).resolved_at, null);
    assert.equal((await app.call('PUT', `/api/feedback/${salty.id}/resolved`, { as: MEMBER, body: { resolved: false } })).status, 204);
    again = await app.call('GET', `/api/workspaces/${id}/feedback`, { as: MEMBER });
    assert.equal(again.json.find((f) => f.id === salty.id).resolved_at, null);
    assert.equal((await app.call('PUT', `/api/feedback/${salty.id}/resolved`, { as: MEMBER, body: { resolved: 'yes' } })).status, 400);
    assert.equal((await app.call('PUT', '/api/feedback/99999999/resolved', { as: MEMBER, body: { resolved: true } })).status, 404);

    assert.equal((await app.call('POST', `/api/shares/${shareId}/revoke`, { as: MEMBER })).status, 204);
    assert.equal((await app.call('POST', `/api/shares/${shareId}/revoke`, { as: MEMBER })).status, 204);   // idempotent
    const gone = await app.call('GET', `/api/share/${token}`);
    assert.equal(gone.status, 404);
    assert.equal(typeof gone.json.error, 'string');
    const late = await app.call('POST', `/api/share/${token}/feedback`, { body: { note: 'hello?' } });
    assert.equal(late.status, 404);

    // Malformed tokens never reach SQL.
    assert.equal((await app.call('GET', '/api/share/abc')).status, 404);
    assert.equal((await app.call('GET', `/api/share/${'a'.repeat(42)}!`)).status, 404);
  });

  it('public feedback is validated and capped', async () => {
    const { json: share } = await app.call('POST', `/api/workspaces/${ids.workspace}/shares`, { as: MEMBER });
    const post = (body) => app.call('POST', `/api/share/${share.token}/feedback`, { body });
    assert.equal((await post({ note: '   ' })).status, 400);
    const tooLong = await post({ note: 'x'.repeat(2001) });
    assert.equal(tooLong.status, 400);
    assert.match(tooLong.json.error, /too long/);
    assert.equal((await post({ note: 'ok', itemId: '12' })).status, 400);
    assert.equal((await post({ note: 'ok', itemId: 1.5 })).status, 400);
    assert.equal((await post({ note: 'ok', clientName: 42 })).status, 400);
    assert.equal((await post({})).status, 400);
    assert.equal((await post({ note: 'x'.repeat(70 * 1024) })).status, 413);   // 64kb body cap
    assert.equal((await post({ note: 'ok', targetKind: 'item', targetIds: ['1'] })).status, 400);
    assert.equal((await post({ note: 'ok', targetKind: 'item', targetIds: Array(101).fill(1) })).status, 400);
    assert.equal((await post({ note: 'ok', targetKind: 'item', targetIds: [1], targetLabels: [1] })).status, 400);
    assert.equal((await post({ note: 'ok', targetKind: 7, targetIds: [1] })).status, 400);
    assert.equal((await post({ note: 'ok', imageKeys: 'ops-menu-manager/feedback/x.png' })).status, 400);
    assert.equal((await post({ note: 'ok', imageKeys: Array(6).fill('k') })).status, 400);
    const kind = await post({ note: 'ok', targetKind: 'dish', targetIds: [1] });
    assert.equal(kind.status, 400);
    assert.equal(kind.json.error, 'unknown target kind');
    assert.equal((await app.call('POST', `/api/share/${share.token}/feedback`, { raw: '{not json' })).status, 400);

    // 500 notes per share.
    await owner.query(
      `insert into public.share_feedback (share_id, workspace_id, note)
       select $1, $2, 'n' || g from generate_series(1, 500) g`, [share.id, ids.workspace]);
    const full = await post({ note: 'one more' });
    assert.equal(full.status, 400);
    assert.equal(full.json.error, 'feedback limit reached');
  });

  it('feedback on categories, modifiers and several items at once', async () => {
    const { json: share } = await app.call('POST', `/api/workspaces/${ids.workspace}/shares`, { as: MEMBER });
    const post = (body) => app.call('POST', `/api/share/${share.token}/feedback`, { body });
    assert.equal((await post({
      note: 'Raise $1', targetKind: 'item', targetIds: [1, 2, 3], targetLabels: ['A', 'B', 'C'],
      context: 'Burgers · Lunch', menuName: 'Lunch', source: 'both',
    })).status, 204);
    assert.equal((await post({ note: 'Drop it', targetKind: 'modifier', targetIds: [8], targetLabels: ['Sauce'], context: 'Used by A' })).status, 204);
    assert.equal((await post({ note: 'No targets', targetKind: 'category', targetIds: [] })).status, 400);

    const list = (await app.call('GET', `/api/workspaces/${ids.workspace}/feedback`, { as: MEMBER })).json
      .filter((f) => f.share_id === share.id);
    const bulk = list.find((f) => f.note === 'Raise $1');
    assert.equal(bulk.target_kind, 'item');
    assert.deepEqual(bulk.target_ids, [1, 2, 3]);
    assert.deepEqual(bulk.target_labels, ['A', 'B', 'C']);
    assert.equal(bulk.item_id, null);
    assert.equal(bulk.context, 'Burgers · Lunch');
    assert.equal(bulk.source, 'both');
    assert.equal((await post({ note: 'x', source: 'web' })).status, 400);
    assert.equal((await post({ note: 'x', source: 3 })).status, 400);
    const mod = list.find((f) => f.note === 'Drop it');
    assert.equal(mod.target_kind, 'modifier');
    assert.deepEqual(mod.target_ids, [8]);
  });

  describe('client feedback images', () => {
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(64)]);
    const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(64)]);
    const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 0, 0, 0]), Buffer.from('WEBPVP8 '), crypto.randomBytes(32)]);
    let s3Calls;
    let s3Fails;
    let s;
    let share;
    const s3 = { send: async (cmd) => { if (s3Fails) throw new Error('s3 down'); s3Calls.push(cmd.input); return {}; } };
    const upload = (bytes, { token = share.token, type = 'image/png', server = s } = {}) =>
      server.call('POST', `/api/share/${token}/images`, { bytes, headers: { 'Content-Type': type } });
    const imageCount = async (shareId) =>
      (await owner.query('select count(*)::int as n from public.share_feedback_images where share_id = $1', [shareId])).rows[0].n;

    before(async () => {
      s = await serve({ pool, auth: createAuth({ AUTH_MODE: 'dev' }), uploads: createUploadSigner(UPLOAD_ENV, { s3 }), distDir, env: {}, shareRateLimits: { image: 1000 } });
      share = (await app.call('POST', `/api/workspaces/${ids.workspace}/shares`, { as: MEMBER })).json;
    });
    after(async () => { await s?.close(); });
    const reset = () => { s3Calls = []; s3Fails = false; };

    it('sniffImage trusts bytes, not names or headers', () => {
      assert.deepEqual(sniffImage(PNG), { ext: 'png', type: 'image/png' });
      assert.deepEqual(sniffImage(JPEG), { ext: 'jpg', type: 'image/jpeg' });
      assert.deepEqual(sniffImage(WEBP), { ext: 'webp', type: 'image/webp' });
      for (const b of [Buffer.from('GIF89a......'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        Buffer.from('<html><script>alert(1)</script>'), Buffer.from('RIFF\0\0\0\0WAVEfmt '), PNG.subarray(0, 7),
        Buffer.alloc(0), Buffer.concat([Buffer.from([0]), PNG])]) {
        assert.equal(sniffImage(b), null, b.subarray(0, 12).toString('hex'));
      }
      assert.equal(sniffImage('not a buffer'), null);
    });

    it('stores a checked image under a key the database generated', async () => {
      reset();
      for (const [bytes, ext, type] of [[PNG, 'png', 'image/png'], [JPEG, 'jpg', 'image/jpeg'], [WEBP, 'webp', 'image/webp']]) {
        // The declared type is ignored: a PNG labelled image/jpeg is stored as a PNG.
        const r = await upload(bytes, { type: 'image/jpeg' });
        assert.equal(r.status, 201, r.text);
        assert.match(r.json.key, new RegExp(`^ops-menu-manager/feedback/${share.id}/[0-9a-f]{32}\\.${ext}$`));
        assert.equal(r.json.url, `https://aio-assets.internal.dev.aioapp.com/${r.json.key}`);
        const put = s3Calls.at(-1);
        assert.equal(put.Bucket, 'aio-assets-internal');
        assert.equal(put.Key, r.json.key);
        assert.equal(put.ContentType, type);
        assert.ok(Buffer.from(put.Body).equals(bytes));
      }
      assert.equal(s3Calls.length, 3);
    });

    it('rejects bad bytes, oversize bodies and bad tokens before S3', async () => {
      reset();
      const before = await imageCount(share.id);
      for (const bytes of [Buffer.from('<html><script>alert(1)</script></html>'), Buffer.from('GIF89a1234567890'),
        Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), Buffer.alloc(0)]) {
        const r = await upload(bytes, { type: 'image/png' });
        assert.equal(r.status, 400);
        assert.match(r.json.error, /JPEG, PNG or WebP/);
      }
      const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
      assert.equal((await upload(big)).status, 413);
      assert.equal((await upload(PNG, { token: 'A'.repeat(43) })).status, 404, 'unknown token');
      assert.equal((await upload(PNG, { token: 'short' })).status, 404, 'malformed token');
      assert.equal(s3Calls.length, 0, 'nothing reached S3');
      assert.equal(await imageCount(share.id), before, 'nothing recorded');

      const other = (await app.call('POST', `/api/workspaces/${ids.workspace}/shares`, { as: MEMBER })).json;
      await app.call('POST', `/api/shares/${other.id}/revoke`, { as: MEMBER });
      assert.equal((await upload(PNG, { token: other.token })).status, 404, 'revoked link');
      assert.equal(s3Calls.length, 0);
    });

    it('caps images per share; a failed S3 upload does not count', async () => {
      reset();
      const capped = (await app.call('POST', `/api/workspaces/${ids.workspace}/shares`, { as: MEMBER })).json;
      s3Fails = true;
      const failed = await upload(PNG, { token: capped.token });
      assert.equal(failed.status, 500);
      assert.equal(typeof failed.json.error, 'string');
      assert.equal(await imageCount(capped.id), 0, 'reservation released');
      s3Fails = false;

      await owner.query(`insert into public.share_feedback_images (key, share_id)
                         select 'ops-menu-manager/feedback/' || $1 || '/' || g || '.png', $1::uuid from generate_series(1, 50) g`, [capped.id]);
      const full = await upload(PNG, { token: capped.token });
      assert.equal(full.status, 400);
      assert.equal(full.json.error, 'image limit reached');
      assert.equal(s3Calls.length, 0);
    });

    it('notes accept only images uploaded through the same link', async () => {
      reset();
      const mine = (await upload(PNG)).json.key;
      const other = (await app.call('POST', `/api/workspaces/${ids.workspace}/shares`, { as: MEMBER })).json;
      const theirs = (await upload(JPEG, { token: other.token })).json.key;
      const post = (imageKeys) => app.call('POST', `/api/share/${share.token}/feedback`, { body: { note: 'see photo', imageKeys } });

      for (const keys of [[theirs], [mine, theirs], ['ops-menu-manager/menu/logo.png'], [`ops-menu-manager/feedback/${share.id}/guess.png`]]) {
        const r = await post(keys);
        assert.equal(r.status, 400, JSON.stringify(keys));
        assert.equal(r.json.error, 'unknown image');
      }
      assert.equal((await post([mine, mine])).status, 204);
      const note = (await app.call('GET', `/api/workspaces/${ids.workspace}/feedback`, { as: MEMBER })).json
        .find((f) => f.note === 'see photo');
      assert.deepEqual(note.image_keys, [mine]);
      assert.deepEqual(note.image_urls, [`https://aio-assets.internal.dev.aioapp.com/${mine}`]);
    });

    it('without bucket config the route is a 500 and nothing is recorded', async () => {
      const off = await serve({ pool, auth: createAuth({ AUTH_MODE: 'dev' }), uploads: createUploadSigner({}), distDir, env: {} });
      const orig = console.error;
      console.error = () => {};
      try {
        const before = await imageCount(share.id);
        const r = await upload(PNG, { server: off });
        assert.equal(r.status, 500);
        assert.equal(await imageCount(share.id), before);
      } finally {
        console.error = orig;
        await off.close();
      }
    });

    it('is rate limited per IP', async () => {
      const limited = await serve({ pool, auth: createAuth({ AUTH_MODE: 'dev' }), uploads: createUploadSigner(UPLOAD_ENV, { s3 }), distDir, env: {}, shareRateLimits: { image: 2 } });
      try {
        const token = 'B'.repeat(43);
        for (let i = 0; i < 2; i++) assert.equal((await upload(PNG, { token, server: limited })).status, 404);
        assert.equal((await upload(PNG, { token, server: limited })).status, 429);
      } finally {
        await limited.close();
      }
    });
  });

  it('public share routes are rate limited per IP', async () => {
    const s = await serve({ pool, auth: createAuth({ AUTH_MODE: 'dev' }), uploads: createUploadSigner({}), distDir, env: {}, shareRateLimits: { get: 3, post: 2 } });
    try {
      const token = 'A'.repeat(43);
      for (let i = 0; i < 3; i++) assert.equal((await s.call('GET', `/api/share/${token}`)).status, 404);
      const limited = await s.call('GET', `/api/share/${token}`);
      assert.equal(limited.status, 429);
      assert.equal(typeof limited.json.error, 'string');
      assert.ok(Number(limited.headers.get('retry-after')) > 0);

      for (let i = 0; i < 2; i++) assert.equal((await s.call('POST', `/api/share/${token}/feedback`, { body: { note: 'x' } })).status, 404);
      assert.equal((await s.call('POST', `/api/share/${token}/feedback`, { body: { note: 'x' } })).status, 429);

      // Signed-in routes are not affected.
      assert.equal((await s.call('GET', '/api/me', { as: MEMBER })).status, 200);
    } finally {
      await s.close();
    }
  });

  it('malformed ids are 400 before SQL', async () => {
    const cases = [
      ['GET', '/api/workspaces/not-a-uuid'],
      ['PATCH', '/api/workspaces/1', { name: 'x' }],
      ['DELETE', '/api/workspaces/1'],
      ['PUT', '/api/workspaces/abc/data', { expectedVersion: 1, data: {}, schemaVersion: 15 }],
      ['GET', '/api/workspaces/abc/version'],
      ['GET', '/api/workspaces/abc/lock'],
      ['POST', '/api/workspaces/abc/lock/claim', { staleAfterMs: 1 }],
      ['POST', '/api/workspaces/abc/lock/force-claim'],
      ['PUT', '/api/profiles/abc/role', { role: 'admin' }],
      ['DELETE', '/api/profiles/abc'],
      ['POST', '/api/workspaces/abc/shares'],
      ['GET', '/api/workspaces/abc/feedback'],
      ['POST', '/api/shares/abc/revoke'],
      ['PUT', '/api/feedback/abc/resolved', { resolved: true }],
      ['PUT', '/api/feedback/0/resolved', { resolved: true }],
    ];
    for (const [m, u, body] of cases) {
      const r = await app.call(m, u, { as: ADMIN, body });
      assert.equal(r.status, 400, `${m} ${u}`);
      assert.equal(typeof r.json.error, 'string');
    }
  });

  it('serves the SPA with deep-link fallback; unknown /api is JSON 404', async () => {
    for (const p of ['/', '/share/abc', '/workspaces', '/team', '/login']) {
      const r = await app.call('GET', p);
      assert.equal(r.status, 200, p);
      assert.match(r.text, /<title>spa<\/title>/);
      assert.match(r.headers.get('content-type'), /text\/html/);
      assert.equal(r.headers.get('cache-control'), 'no-cache', p);
      assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    }
    const asset = await app.call('GET', '/assets/index-abc123.js');
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal((await app.call('GET', '/assets/missing-123.js')).status, 404);

    const unknown = await app.call('GET', '/api/unknown', { as: MEMBER });
    assert.equal(unknown.status, 404);
    assert.deepEqual(unknown.json, { error: 'Not found' });
    const unknownAnon = await app.call('GET', '/api/unknown');
    assert.equal(unknownAnon.status, 401);
    assert.notEqual(unknownAnon.json, undefined);
  });

  it('upload signing validates input and signs under ops-menu-manager/', async () => {
    const sign = (body) => app.call('POST', '/api/uploads/sign', { as: MEMBER, body });
    const envelopeKeys = ['data', 'error', 'message', 'success'];

    for (const body of [
      { name: 'a.png', folder: 'assets', fileType: 'image/png' },
      { name: 'a.png', folder: '../x', fileType: 'image/png' },
      { name: 'a.png', fileType: 'image/png' },
      { name: 'a.gif', folder: 'menu', fileType: 'image/gif' },
      { name: '../a.png', folder: 'menu', fileType: 'image/png' },
      { name: 'a/b.png', folder: 'menu', fileType: 'image/png' },
      { folder: 'menu', fileType: 'image/png' },
    ]) {
      const r = await sign(body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.deepEqual(Object.keys(r.json).sort(), envelopeKeys);
      assert.equal(r.json.success, false);
      assert.equal(r.json.data, null);
    }

    const ok = await sign({ name: 'Café Burger.PNG', folder: 'menu', fileType: 'IMAGE/PNG' });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.success, true);
    assert.equal(ok.json.error, null);
    const { signedUrl, filename, publicUrl } = ok.json.data;
    assert.match(filename, /^ops-menu-manager\/menu\/\d+-[0-9a-f-]{36}-Cafe-Burger\.PNG$/);
    assert.equal(publicUrl, `https://aio-assets.internal.dev.aioapp.com/${filename}`);
    const u = new URL(signedUrl);
    assert.equal(u.host, 'aio-assets-internal.s3.us-west-2.amazonaws.com');
    assert.equal(decodeURIComponent(u.pathname.slice(1)), filename);
    assert.equal(u.searchParams.get('X-Amz-SignedHeaders'), 'content-type;host');
    assert.equal(u.searchParams.get('X-Amz-Expires'), '300');
    assert.ok(![...u.searchParams.keys()].some((k) => k.toLowerCase().includes('checksum')), 'no checksum params');
  });

  it('upload signing without bucket config is a 500 envelope', async () => {
    const s = await serve({ pool, auth: createAuth({ AUTH_MODE: 'dev' }), uploads: createUploadSigner({ S3_BUCKET: 'b', AWS_REGION: 'us-west-2' }), distDir, env: {} });
    const orig = console.error;
    console.error = () => {};
    try {
      const r = await s.call('POST', '/api/uploads/sign', { as: MEMBER, body: { name: 'a.png', folder: 'menu', fileType: 'image/png' } });
      assert.equal(r.status, 500);
      assert.deepEqual(r.json, { data: null, success: false, error: 'Internal server error.', message: 'Could not generate a signed upload URL.' });
    } finally {
      console.error = orig;
      await s.close();
    }
  });

  it('delete and remove user', async () => {
    assert.equal((await app.call('DELETE', `/api/profiles/${ids[ADMIN]}`, { as: ADMIN })).status, 400);
    assert.equal((await app.call('DELETE', `/api/profiles/${ids[OTHER]}`, { as: ADMIN })).status, 204);
    assert.equal((await app.call('DELETE', `/api/profiles/${ids[OTHER]}`, { as: ADMIN })).status, 404);
    assert.equal((await app.call('DELETE', `/api/workspaces/${ids.workspace}`, { as: MEMBER })).status, 204);
    assert.equal((await app.call('GET', `/api/workspaces/${ids.workspace}`, { as: MEMBER })).status, 404);
    assert.deepEqual((await app.call('GET', '/api/workspaces', { as: MEMBER })).json, []);
  });

  it('unexpected database errors are a generic 500', async () => {
    const broken = { query: async () => { throw Object.assign(new Error('relation "secret_table" does not exist'), { code: '42P01' }); } };
    const s = await serve({ pool: broken, auth: createAuth({ AUTH_MODE: 'dev' }), uploads: createUploadSigner({}), distDir, env: {} });
    const orig = console.error;
    console.error = () => {};
    try {
      const r = await s.call('GET', '/api/me', { as: MEMBER });
      assert.equal(r.status, 500);
      assert.deepEqual(r.json, { error: 'Internal server error' });
    } finally {
      console.error = orig;
      await s.close();
    }
  });
});
