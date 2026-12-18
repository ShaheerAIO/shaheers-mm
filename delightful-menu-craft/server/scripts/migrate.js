/**
 * migrate.js — applies aws/db/schema.sql and sets up the API's login role.
 *
 * Connects as the database OWNER (PGHOST / PGUSER / PGPASSWORD / PGDATABASE,
 * or DATABASE_URL; DB_SSL_CA as for the server), then in one transaction:
 *   1. runs schema.sql (idempotent: `if not exists` / `or replace`),
 *   2. creates the login named API_DB_USER with password API_DB_PASSWORD, or
 *      resets that password when it already exists,
 *   3. grants it menu_api and CONNECT on the database.
 * Safe to re-run. Prints counts only, never the password.
 *
 * On AWS it runs as a one-off ECS task with the app image:
 *   node server/scripts/migrate.js
 */
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { dbConfig } = require('../db');

const SCHEMA = path.join(__dirname, '..', '..', 'aws', 'db', 'schema.sql');

async function main() {
  const env = process.env;
  if (!env.DATABASE_URL && !env.PGHOST) throw new Error('DATABASE_URL or PGHOST is not set');
  const apiUser = (env.API_DB_USER || '').trim();
  const apiPassword = env.API_DB_PASSWORD || '';
  if (!apiUser) throw new Error('API_DB_USER is not set');
  if (!apiPassword) throw new Error('API_DB_PASSWORD is not set');

  const schema = fs.readFileSync(SCHEMA, 'utf8');
  const client = new Client(dbConfig(env));
  await client.connect();
  try {
    const { rows: [who] } = await client.query('select current_user as usr, current_database() as db');
    if (who.usr === apiUser) throw new Error('Run migrate.js as the database owner, not as API_DB_USER');
    console.log(`Connected to database ${who.db} as ${who.usr}`);

    await client.query('begin');
    await client.query(schema);
    console.log('Applied schema.sql');

    const { rows: [{ exists }] } = await client.query(
      'select exists (select 1 from pg_roles where rolname = $1) as exists', [apiUser]);
    // Role names and passwords can't be bind parameters; quote them server-side.
    const { rows: [{ ddl }] } = await client.query(
      exists
        ? "select format('alter role %I with login password %L', $1::text, $2::text) as ddl"
        : "select format('create role %I with login password %L', $1::text, $2::text) as ddl",
      [apiUser, apiPassword]);
    await client.query(ddl);
    const { rows: [{ grants }] } = await client.query(
      "select format('grant menu_api to %I; grant connect on database %I to %I', $1::text, current_database(), $1::text) as grants",
      [apiUser]);
    await client.query(grants);
    console.log(`${exists ? 'Updated' : 'Created'} login ${apiUser}; granted menu_api and connect`);

    await client.query('commit');
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  }

  const { rows: [c] } = await client.query(`
    select
      (select count(*)::int from pg_tables where schemaname = 'public') as tables,
      (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and has_function_privilege('menu_api', p.oid, 'execute')) as api_functions,
      (select extversion from pg_extension where extname = 'pgcrypto') as pgcrypto,
      (select count(*)::int from public.users) as users,
      (select count(*)::int from public.workspaces) as workspaces`);
  console.log(`OK: ${c.tables} tables, ${c.api_functions} functions executable by menu_api, ` +
    `pgcrypto ${c.pgcrypto}, ${c.users} users, ${c.workspaces} workspaces`);
  await client.end();
}

main().catch((e) => {
  // pg errors never contain the bind parameters, but a failed DDL statement's
  // text could; print only the message and SQLSTATE.
  console.error(`migrate failed: ${e.code ? `[${e.code}] ` : ''}${e.message}`);
  process.exit(1);
});
