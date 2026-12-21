/**
 * uploads.js — port of supabase/functions/get-signed-upload-url. Hands the
 * browser a short-lived presigned S3 PUT URL; the file goes straight from the
 * browser to S3 and never passes through this server.
 *
 * The one exception is images clients attach to preview-link feedback: those
 * callers aren't signed in, so the server receives the bytes, checks them
 * (sniffImage) and stores them itself (putFeedbackImage) under a key the
 * database generated.
 *
 * Credentials come from the SDK's default chain (the ECS task role on AWS).
 * The bucket is shared with other teams, so every key is forced under
 * `ops-menu-manager/` and `folder` is an allowlist. The bucket is private; the
 * returned publicUrl points at the CloudFront distribution in front of it
 * (ASSET_PUBLIC_BASE_URL).
 */
const crypto = require('crypto');
const { PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const ALLOWED_FILE_TYPES = new Set(['image/jpeg', 'image/png']);
const ALLOWED_FOLDERS = new Set(['menu']);
const KEY_PREFIX = 'ops-menu-manager';
const URL_TTL_SECONDS = 5 * 60;

// Same { data, success, error, message } envelope the edge function returned.
function envelope(res, status, message, data = null, error = null) {
  return res.status(status).json({ data, success: status >= 200 && status < 300, error, message });
}

// Rejects path traversal / control characters and normalizes the rest into a
// safe filename (strips accents, swaps unsafe characters for '-').
function sanitizeName(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 255) return null;
  if (trimmed.includes('..') || /[/\\\x00-\x1f\x7f]/.test(trimmed)) return null;

  const sanitized = trimmed
    .normalize('NFKD')
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');

  return sanitized && sanitized.length <= 255 ? sanitized : null;
}

function encodeObjectKey(key) {
  return key.split('/').map(encodeURIComponent).join('/');
}

const FEEDBACK_PREFIX = `${KEY_PREFIX}/feedback/`;

/**
 * The image type a file's first bytes prove, or null. The declared
 * Content-Type is never trusted: it is whatever the client says.
 * @param {Buffer} buf
 * @returns {{ ext: 'jpg' | 'png' | 'webp', type: string } | null}
 */
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  const at = (offset, bytes) => buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);
  if (at(0, [0xff, 0xd8, 0xff])) return { ext: 'jpg', type: 'image/jpeg' };
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { ext: 'png', type: 'image/png' };
  if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return { ext: 'webp', type: 'image/webp' };
  return null;
}

/**
 * @param {object} [env]
 * @param {{ s3?: { send: Function } }} [o]  s3: a stand-in S3 client (tests)
 */
function createUploadSigner(env = process.env, { s3 } = {}) {
  const bucket = (env.S3_BUCKET || '').trim();
  const region = (env.AWS_REGION || '').trim();
  const publicBase = (env.ASSET_PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');
  const missing = [
    !bucket && 'S3_BUCKET',
    !region && 'AWS_REGION',
    !publicBase && 'ASSET_PUBLIC_BASE_URL',
  ].filter(Boolean);

  const client = missing.length
    ? null
    : s3 || new S3Client({
        region,
        // The SDK's default flexible-checksum behavior signs an x-amz-checksum-crc32
        // header computed against an empty body (the file isn't available while
        // presigning). The browser's real upload then mismatches and S3 rejects it.
        requestChecksumCalculation: 'WHEN_REQUIRED',
      });

  async function handle(req, res) {
    const payload = req.body && typeof req.body === 'object' ? req.body : null;
    if (!payload) {
      return envelope(res, 400, 'A valid JSON request body is required.', null, 'Invalid JSON body.');
    }
    const name = sanitizeName(payload.name);
    const folder = typeof payload.folder === 'string' && ALLOWED_FOLDERS.has(payload.folder) ? payload.folder : null;
    const fileType = typeof payload.fileType === 'string' ? payload.fileType.trim().toLowerCase() : '';

    if (!name) return envelope(res, 400, 'A safe image filename is required.', null, 'Invalid name.');
    if (!folder) return envelope(res, 400, 'Unknown upload folder.', null, 'Invalid folder.');
    if (!ALLOWED_FILE_TYPES.has(fileType)) {
      return envelope(res, 400, 'Only JPEG and PNG images are allowed.', null, 'Invalid fileType.');
    }

    if (!client) {
      console.error(`uploads/sign: server configuration is missing ${missing.join(', ')}`);
      return envelope(res, 500, 'Could not generate a signed upload URL.', null, 'Internal server error.');
    }

    try {
      // Presigning is a local computation with the task role's credentials; no
      // network call to S3 and no file bytes are involved.
      const filename = `${KEY_PREFIX}/${folder}/${Date.now()}-${crypto.randomUUID()}-${name}`;
      const command = new PutObjectCommand({ Bucket: bucket, Key: filename, ContentType: fileType });
      const signedUrl = await getSignedUrl(client, command, {
        expiresIn: URL_TTL_SECONDS,
        // Bind Content-Type into the SigV4 signature; the browser PUT must send this exact value.
        signableHeaders: new Set(['content-type']),
      });
      const publicUrl = `${publicBase}/${encodeObjectKey(filename)}`;
      return envelope(res, 200, 'Signed upload URL generated successfully', { signedUrl, filename, publicUrl }, null);
    } catch (e) {
      // Never include credentials or raw SDK internals in the response.
      console.error('uploads/sign failed:', e instanceof Error ? e.message : 'Unknown error');
      return envelope(res, 500, 'Could not generate a signed upload URL.', null, 'Internal server error.');
    }
  }

  /** Stores a feedback image. Only keys under ops-menu-manager/feedback/ are accepted. */
  async function putFeedbackImage(key, body, contentType) {
    if (!client) throw new Error(`uploads are not configured (${missing.join(', ')})`);
    if (typeof key !== 'string' || !key.startsWith(FEEDBACK_PREFIX) || key.includes('..')) {
      throw new Error('refusing to store a feedback image outside the feedback prefix');
    }
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: 'public, max-age=31536000, immutable',
    }));
  }

  /** Public (CloudFront) URL for a stored key, or null when uploads aren't configured. */
  const publicUrl = (key) => (publicBase ? `${publicBase}/${encodeObjectKey(key)}` : null);

  return { handle, missing, canStore: Boolean(client), putFeedbackImage, publicUrl };
}

module.exports = { createUploadSigner, sanitizeName, sniffImage };
