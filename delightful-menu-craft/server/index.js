/**
 * index.js — Ops Menu Manager on AWS (ECS Fargate behind aio-internal-alb):
 * serves the built SPA and the JSON API over Postgres. Environment variables
 * are documented in aws/README.md ("Server").
 */
const path = require('path');
const { createApp } = require('./app');
const { createAuth } = require('./auth');
const { createPool } = require('./db');
const { createUploadSigner } = require('./uploads');

function main() {
  const env = process.env;
  if (!env.DATABASE_URL && !env.PGHOST) throw new Error('DATABASE_URL or PGHOST is not set');

  const auth = createAuth(env);
  const pool = createPool(env);
  const uploads = createUploadSigner(env);
  if (uploads.missing.length) {
    // A production container without these would serve menus whose images can't be uploaded.
    const required = uploads.missing.filter((v) => v === 'S3_BUCKET' || v === 'ASSET_PUBLIC_BASE_URL');
    if (env.NODE_ENV === 'production' && required.length) {
      throw new Error(`${required.join(', ')} not set (required when NODE_ENV=production)`);
    }
    console.warn(`Image uploads disabled: ${uploads.missing.join(', ')} not set`);
  }
  const distDir = path.resolve(env.DIST_DIR || path.join(__dirname, '..', 'dist'));

  const app = createApp({ pool, auth, uploads, distDir, env });
  const port = Number(env.PORT) || 8080;
  const server = app.listen(port, () =>
    console.log(`Ops Menu Manager on :${port} (${env.APP_ENV || 'local'}, auth ${auth.mode}, dist ${distDir})`));
  // Outlive the ALB's 60s idle timeout so it never reuses a socket we just closed.
  server.keepAliveTimeout = 65 * 1000;
  server.headersTimeout = 66 * 1000;

  let stopping = false;
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: draining`);
    setTimeout(() => process.exit(1), 25 * 1000).unref();   // ECS sends SIGKILL after 30s
    server.close(async () => {
      await pool.end().catch((e) => console.error('pool.end failed:', e.message));
      process.exit(0);
    });
    server.closeIdleConnections();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error(e);
    process.exit(1);
  }
}
