/**
 * db.js — the Postgres pool. The API's login role only has EXECUTE on the
 * functions in aws/db/schema.sql (role menu_api), so every query here is a
 * single function call.
 */
const fs = require('fs');
const { Pool, types } = require('pg');

// bigint (version, item_id, feedback ids) as JSON numbers, not strings.
types.setTypeParser(20, (v) => Number(v));
// bigint[] (feedback target ids) likewise.
const parseBigintArray = types.getTypeParser(1016);
types.setTypeParser(1016, (v) => parseBigintArray(v).map((x) => (x === null ? null : Number(x))));

function dbConfig(env = process.env) {
  // Without DATABASE_URL, pg reads PGHOST / PGUSER / PGPASSWORD / PGDATABASE itself.
  const cfg = env.DATABASE_URL ? { connectionString: env.DATABASE_URL } : {};
  if (env.DB_SSL_CA) cfg.ssl = { ca: fs.readFileSync(env.DB_SSL_CA, 'utf8'), rejectUnauthorized: true };
  return cfg;
}

function createPool(env = process.env, extra = {}) {
  const pool = new Pool({ ...dbConfig(env), max: 10, ...extra });
  // An idle client losing its connection must not crash the process.
  pool.on('error', (e) => console.error('Postgres pool error:', e.message));
  return pool;
}

// SQLSTATEs raised on purpose by schema.sql, and the HTTP status each means.
const SQLSTATE_STATUS = { '42501': 403, '22023': 400, P0002: 404 };

module.exports = { createPool, dbConfig, SQLSTATE_STATUS };
