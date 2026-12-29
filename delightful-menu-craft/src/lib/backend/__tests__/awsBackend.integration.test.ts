// End-to-end: the real AWS client (createAwsBackend) against the real Express
// server and a real Postgres, AUTH_MODE=dev. Skipped unless the env var is set:
//
//   docker run -d --rm --name mm-int-pg -e POSTGRES_PASSWORD=dev -p 127.0.0.1:5436:5432 postgres:16
//   MM_INTEGRATION_DATABASE_URL=postgres://postgres:dev@127.0.0.1:5436/postgres npm test
//
// The URL must be an owner/superuser connection to a throwaway server: the test
// creates (and drops) its own database and an API login holding only menu_api.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Backend } from '../types';

const OWNER_URL = process.env.MM_INTEGRATION_DATABASE_URL;
const SERVER = path.resolve(__dirname, '../../../../server');
const SCHEMA = path.resolve(__dirname, '../../../../aws/db/schema.sql');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKENS_KEY = 'mm.aws.auth';

describe.skipIf(!OWNER_URL)('client ↔ server integration (real Postgres)', () => {
  const dbName = `mm_int_${Date.now()}`;
  const apiUser = `mm_int_api_${Date.now()}`;
  let owner: any;
  let pool: any;
  let httpServer: any;
  let base = '';
  const realFetch = globalThis.fetch;

  /** A fresh client module instance acting as `email`, seeded exactly as devSignIn() does. */
  async function clientFor(email: string | null): Promise<Backend> {
    localStorage.clear();
    vi.resetModules();
    if (email) {
      vi.stubGlobal('prompt', () => email);
    }
    const { createAwsBackend } = await import('../awsBackend');
    const backend = createAwsBackend();
    if (email) {
      const r = await backend.auth.signInWithMicrosoft('http://x/');
      expect(r.error).toBeNull();
    }
    return backend;
  }
  // Each client keeps its session in localStorage; swap the stored session per actor.
  const sessions = new Map<string, string>();
  async function as(email: string): Promise<Backend> {
    const backend = await clientFor(email);
    sessions.set(email, localStorage.getItem(TOKENS_KEY)!);
    return backend;
  }
  /** Restore the actor's session before each call: wraps every method. */
  function bind(email: string, backend: Backend): Backend {
    const wrap = (obj: any): any =>
      new Proxy(obj, {
        get(t, k) {
          const v = t[k];
          if (typeof v === 'function') {
            return (...a: unknown[]) => {
              localStorage.setItem(TOKENS_KEY, sessions.get(email)!);
              return v.apply(t, a);
            };
          }
          return v && typeof v === 'object' ? wrap(v) : v;
        },
      });
    return wrap(backend);
  }

  beforeAll(async () => {
    const req = createRequire(path.join(SERVER, 'package.json'));
    const { Client } = req('pg');
    const { createApp } = req('./app');
    const { createAuth } = req('./auth');
    const { createPool } = req('./db');

    const admin = new Client({ connectionString: OWNER_URL });
    await admin.connect();
    await admin.query(`create database ${dbName}`);
    await admin.query(`create role ${apiUser} login password 'pw'`);
    await admin.end();

    const ownerUrl = new URL(OWNER_URL!);
    ownerUrl.pathname = '/' + dbName;
    owner = new Client({ connectionString: ownerUrl.toString() });
    await owner.connect();
    await owner.query(fs.readFileSync(SCHEMA, 'utf8'));
    await owner.query(`grant menu_api to ${apiUser}`);
    const apiUrl = new URL(ownerUrl);
    apiUrl.username = apiUser;
    apiUrl.password = 'pw';
    pool = createPool({ DATABASE_URL: apiUrl.toString() });

    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-int-dist-'));
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html>');
    httpServer = createApp({
      pool,
      auth: createAuth({ AUTH_MODE: 'dev' }),
      uploads: null,
      distDir,
      env: { APP_ENV: 'local', AUTH_MODE: 'dev' },
    }).listen(0, '127.0.0.1');
    await new Promise((r) => httpServer.once('listening', r));
    base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;

    vi.stubGlobal('fetch', (input: any, init?: any) =>
      realFetch(typeof input === 'string' && input.startsWith('/') ? base + input : input, init),
    );
    // Same-origin for happy-dom's fetch (it enforces CORS against the page origin).
    (window as any).happyDOM.setURL(base + '/');
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await new Promise((r) => httpServer?.close(r));
    await pool?.end();
    await owner?.end();
    const { Client } = createRequire(path.join(SERVER, 'package.json'))('pg');
    const admin = new Client({ connectionString: OWNER_URL });
    await admin.connect();
    await admin.query(`drop database if exists ${dbName} with (force)`);
    await admin.query(`drop role if exists ${apiUser}`);
    await admin.end();
  });

  it('full flow', async () => {
    const aliceEmail = 'alice@aioapp.com';
    const bobEmail = 'bob@aioapp.com';
    const alice = bind(aliceEmail, await as(aliceEmail));
    const bob = bind(bobEmail, await as(bobEmail));

    // identity
    const user = await alice.auth.getUser();
    expect(user?.email).toBe(aliceEmail);
    expect(user?.id).toMatch(UUID);
    expect(user!.id).not.toMatch(/^dev:/);
    expect(await alice.getMyRole()).toBe('member');

    // workspace CRUD
    const data = { menus: [{ id: 1, name: 'Main' }], n: 1 };
    const ws = await alice.createWorkspace('Int WS', data, 8);
    expect(ws.id).toMatch(UUID);
    expect(ws.name).toBe('Int WS');
    expect(typeof ws.version).toBe('number');
    expect((await alice.listWorkspaces()).map((w) => w.id)).toContain(ws.id);
    const row = await alice.getWorkspace(ws.id);
    expect(row.data).toEqual(data);
    expect(row.schema_version).toBe(8);
    expect(typeof row.version).toBe('number');

    // lock + save
    expect(await alice.claimLock(ws.id, 90_000)).toBe(true);
    const data2 = { menus: [], n: 2 };
    const saved = await alice.saveWorkspace(ws.id, row.version, data2, 8);
    expect(saved.outcome).toBe('saved');
    const newVersion = (saved as { version: number }).version;
    expect(typeof newVersion).toBe('number');
    expect(newVersion).toBeGreaterThan(row.version);
    expect(await alice.saveWorkspace(ws.id, row.version, data2, 8)).toEqual({ outcome: 'conflict' });
    expect(await alice.getWorkspaceVersion(ws.id)).toBe(newVersion);
    await alice.heartbeatLock(ws.id);
    const lock = await alice.getLockState(ws.id);
    expect(lock?.locked_by).toBe(user!.id);
    expect(lock?.locked_by_email).toBe(aliceEmail);
    expect(typeof lock?.locked_at).toBe('string');

    // second user while lock is fresh
    expect(await bob.claimLock(ws.id, 90_000)).toBe(false);
    expect(await bob.saveWorkspace(ws.id, newVersion, data2, 8)).toEqual({ outcome: 'not_editor' });

    await alice.renameWorkspace(ws.id, 'Renamed');
    expect((await alice.getWorkspace(ws.id)).name).toBe('Renamed');

    // shares, signed out
    const share = await alice.createShare(ws.id, true);
    expect(share.id).toMatch(UUID);
    expect(typeof share.token).toBe('string');
    expect(share.workspace_id).toBe(ws.id);
    expect((await alice.listShares(ws.id)).map((s) => s.id)).toContain(share.id);

    localStorage.clear();
    const anonBackend = (await (async () => {
      vi.resetModules();
      return (await import('../awsBackend')).createAwsBackend();
    })());
    const snap = await anonBackend.getSharedSnapshot(share.token);
    expect(snap?.snapshot).toEqual(data2);
    expect(snap?.workspace_name).toBe('Renamed');
    expect(snap?.show_optional_modifiers).toBe(true);
    expect(typeof snap?.schema_version).toBe('number');

    await anonBackend.addShareFeedback(share.token, {
      itemId: 42, itemName: 'Burger', menuName: 'Main', clientName: 'Cat', note: '  looks good  ',
    });
    const fb = await alice.listShareFeedback(ws.id);
    expect(fb).toHaveLength(1);
    expect(typeof fb[0].id).toBe('number');
    expect(fb[0].item_id).toBe(42);
    expect(fb[0].note).toBe('looks good');
    expect(fb[0].resolved_at).toBeNull();
    expect(fb[0].target_kind).toBe('item');
    expect(fb[0].image_urls).toEqual([]);
    await alice.setShareFeedbackResolved(fb[0].id, true);
    expect((await alice.listShareFeedback(ws.id))[0].resolved_at).not.toBeNull();

    await alice.revokeShare(share.id);
    expect(await anonBackend.getSharedSnapshot(share.token)).toBeNull();

    // profiles / roles
    const profiles = await alice.listProfiles().catch((e) => e);
    // members may or may not list profiles; the contract is only checked for shape when allowed
    if (Array.isArray(profiles)) expect(profiles[0].role).toMatch(/^(admin|member)$/);

    let err: Error | null = null;
    await alice.setUserRole(bob.auth ? (await bob.auth.getUser())!.id : '', 'admin').catch((e) => (err = e));
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toBeTruthy();
    expect(err!.message).not.toMatch(/^Server error/);

    await owner.query(`update profiles set role = 'admin' where email = $1`, [aliceEmail]);
    // NOTE: awsBackend.getMe() caches /api/me per token, so the running client
    // still reports 'member' until a reload; a fresh client (page load) sees 'admin'.
    expect(await bind(aliceEmail, await as(aliceEmail)).getMyRole()).toBe('admin');
    const list = await alice.listProfiles();
    expect(list.find((p) => p.email === bobEmail)?.role).toBe('member');
    await alice.setUserRole((await bob.auth.getUser())!.id, 'admin');
    expect(await bind(bobEmail, await as(bobEmail)).getMyRole()).toBe('admin');

    await alice.releaseLock(ws.id);
    expect((await alice.getLockState(ws.id))?.locked_by ?? null).toBeNull();
    await alice.deleteWorkspace(ws.id);
    expect((await alice.listWorkspaces()).map((w) => w.id)).not.toContain(ws.id);
  });
});
