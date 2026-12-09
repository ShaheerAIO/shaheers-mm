// Runs schema.sql and the Supabase import against an in-process Postgres
// (PGlite), then exercises every function the API will call.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const sql = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

const ADMIN = '00000000-0000-0000-0000-00000000000a';
const MEMBER = '00000000-0000-0000-0000-00000000000b';
const DUP_OLD = '00000000-0000-0000-0000-00000000000c'; // older duplicate of MEMBER's email
const NO_EMAIL = '00000000-0000-0000-0000-00000000000d';
const GONE = '00000000-0000-0000-0000-00000000000e'; // in audit history only
const WS1 = '10000000-0000-0000-0000-000000000001';
const WS2 = '10000000-0000-0000-0000-000000000002';

let db;
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const all = async (q, p = []) => (await db.query(q, p)).rows;
const rejects = (q, p, code) =>
  assert.rejects(db.query(q, p), (e) => {
    assert.equal(e.code, code, e.message);
    return true;
  });

before(async () => {
  db = new PGlite();
  await db.exec(sql('schema.sql'));
  await db.exec(sql('staging.sql'));
  await db.exec(`
    insert into supabase_export.auth_users values
      ('${ADMIN}',    'Admin@AIOapp.com',  '2025-01-01', '2026-12-01'),
      ('${MEMBER}',   'member@aioapp.com', '2025-02-01', '2026-12-05'),
      ('${DUP_OLD}',  'MEMBER@aioapp.com', '2025-01-15', '2025-03-01'),
      ('${NO_EMAIL}', null,                '2025-03-01', null);
    insert into supabase_export.profiles values
      ('${ADMIN}',   'admin@aioapp.com',  'admin',  '2025-01-01'),
      ('${MEMBER}',  'member@aioapp.com', 'member', '2025-02-01'),
      ('${DUP_OLD}', 'member@aioapp.com', 'member', '2025-01-15');
    insert into supabase_export.workspaces values
      ('${WS1}', 'Lunch',  '{"items":[1]}', 15, 7, '${DUP_OLD}', '${NO_EMAIL}', '2025-04-01', '2025-04-02'),
      ('${WS2}', 'Dinner', '{}',            15, 1, '${ADMIN}',   '${MEMBER}',   '2025-05-01', '2025-05-01');
    insert into supabase_export.audit_log values
      (41, '${WS1}', 'Lunch', 'update', 7, '${DUP_OLD}', 'member@aioapp.com', '2025-04-02'),
      (42, '${WS1}', 'Lunch', 'update', 6, '${GONE}',    'gone@aioapp.com',   '2025-04-01');
  `);
  await db.exec(sql('import-from-supabase.sql'));
});

test('import keeps ids, merges duplicate emails, drops email-less users', async () => {
  const users = await all('select id, email from users order by email');
  assert.deepEqual(users, [
    { id: ADMIN, email: 'admin@aioapp.com' },
    { id: MEMBER, email: 'member@aioapp.com' },
  ]);
  assert.equal((await one('select role from profiles where id = $1', [ADMIN])).role, 'admin');

  const ws1 = await one('select * from workspaces where id = $1', [WS1]);
  assert.equal(ws1.created_by, MEMBER, 'duplicate remapped to the most recently signed-in row');
  assert.equal(ws1.updated_by, null, 'email-less user reference nulled');
  assert.equal(Number(ws1.version), 7);
  assert.deepEqual(ws1.data, { items: [1] });
  assert.equal(ws1.locked_by, null);
  assert.equal(new Date(ws1.updated_at).toISOString(), new Date('2025-04-02').toISOString(),
    'touch trigger did not rewrite updated_at');

  const audit = await all('select id, user_id from audit_log order by id');
  assert.deepEqual(audit.map((a) => [Number(a.id), a.user_id]), [[41, MEMBER], [42, GONE]],
    'import added no audit rows of its own and kept history ids');
  const next = await one(`insert into audit_log (action) values ('probe') returning id`);
  assert.equal(Number(next.id), 43, 'identity sequence continues after imported ids');
  await db.query(`delete from audit_log where action = 'probe'`);
});

test('sign_in links migrated users by email and provisions new ones', async () => {
  const admin = await one(`select * from sign_in('entra-admin', 'ADMIN@aioapp.com')`);
  assert.deepEqual(admin, { id: ADMIN, email: 'admin@aioapp.com', role: 'admin' });
  assert.equal((await one('select idp_subject from users where id = $1', [ADMIN])).idp_subject, 'entra-admin');

  const again = await one(`select * from sign_in('entra-admin', 'admin@aioapp.com')`);
  assert.equal(again.id, ADMIN, 'second sign-in resolves by subject');

  await db.query(`select * from sign_in('entra-member', 'member@aioapp.com')`);
  const fresh = await one(`select * from sign_in('entra-new', 'new.person@aioapp.com')`);
  assert.equal(fresh.role, 'member');
  assert.match(fresh.id, /^[0-9a-f-]{36}$/);

  await rejects(`select * from sign_in('x', 'someone@gmail.com')`, [], '42501');
  await rejects(`select * from sign_in('x', 'evil@aioapp.com.attacker.io')`, [], '42501');
  await rejects(`select * from sign_in('', 'a@aioapp.com')`, [], '22023');
  await rejects(`select * from sign_in('entra-recreated', 'member@aioapp.com')`, [], '42501');
});

test('lock: claim, contend, stale takeover, one lock per user, release', async () => {
  const claim = async (who, ws) =>
    (await one('select claim_workspace_lock($1, $2) as won', [who, ws])).won;

  assert.equal(await claim(MEMBER, WS1), true);
  const state = await one('select * from get_lock_state($1)', [WS1]);
  assert.equal(state.locked_by, MEMBER);
  assert.equal(state.locked_by_email, 'member@aioapp.com', 'email comes from users, not the client');

  assert.equal(await claim(ADMIN, WS1), false, 'live lock held by someone else');
  assert.equal(await claim(MEMBER, WS1), true, 're-claiming your own lock succeeds');

  await db.query(`update workspaces set locked_at = now() - interval '91 seconds' where id = $1`, [WS1]);
  assert.equal(await claim(ADMIN, WS1), true, 'stale lock is claimable');

  assert.equal(await claim(ADMIN, WS2), true);
  assert.equal((await one('select locked_by from workspaces where id = $1', [WS1])).locked_by, null,
    'claiming WS2 dropped the same user\'s lock on WS1');

  await db.query(`update workspaces set locked_at = now() - interval '60 seconds' where id = $1`, [WS2]);
  await db.query('select heartbeat_workspace_lock($1, $2)', [MEMBER, WS2]);
  assert.equal(await claim(MEMBER, WS2), false, 'heartbeat by a non-holder does nothing');
  await db.query('select heartbeat_workspace_lock($1, $2)', [ADMIN, WS2]);
  const age = await one(`select extract(epoch from now() - locked_at) as s from workspaces where id = $1`, [WS2]);
  assert.ok(Number(age.s) < 5, 'holder heartbeat refreshes locked_at');

  await db.query('select release_workspace_lock($1, $2)', [MEMBER, WS2]);
  assert.equal((await one('select locked_by from workspaces where id = $1', [WS2])).locked_by, ADMIN,
    'non-holder cannot release');
  await db.query('select release_workspace_lock($1, $2)', [ADMIN, WS2]);
  assert.equal((await one('select locked_by from workspaces where id = $1', [WS2])).locked_by, null);
});

test('force takeover is admin-only', async () => {
  await db.query('select claim_workspace_lock($1, $2)', [MEMBER, WS1]);

  await rejects('select request_force_takeover($1, $2)', [MEMBER, WS1], '42501');
  await rejects('select force_claim_workspace_lock($1, $2)', [MEMBER, WS1], '42501');

  await db.query('select request_force_takeover($1, $2)', [ADMIN, WS1]);
  assert.equal((await one('select * from get_lock_state($1)', [WS1])).force_takeover_by, ADMIN);

  await db.query('select force_claim_workspace_lock($1, $2)', [ADMIN, WS1]);
  const s = await one('select * from get_lock_state($1)', [WS1]);
  assert.equal(s.locked_by, ADMIN);
  assert.equal(s.force_takeover_by, null);
  await db.query('select release_workspace_lock($1, $2)', [ADMIN, WS1]);
});

test('save is version-guarded and audited; lock churn is not', async () => {
  const before = Number((await one('select count(*) as n from audit_log')).n);
  await db.query('select claim_workspace_lock($1, $2)', [MEMBER, WS2]);
  await db.query('select heartbeat_workspace_lock($1, $2)', [MEMBER, WS2]);
  await db.query('select release_workspace_lock($1, $2)', [MEMBER, WS2]);
  assert.equal(Number((await one('select count(*) as n from audit_log')).n), before,
    'lock-only updates are not audited');

  const v = Number((await one('select get_workspace_version($1) as v', [WS2])).v);
  const save = (who, expected, menus) =>
    one('select * from save_workspace($1, $2, $3, $4, $5)', [who, WS2, expected, JSON.stringify({ menus }), 16]);

  assert.equal((await save(MEMBER, v, ['x'])).outcome, 'not_editor', 'saving without the lock is refused');
  await db.query('select claim_workspace_lock($1, $2)', [MEMBER, WS2]);
  assert.equal((await save(ADMIN, v, ['x'])).outcome, 'not_editor', 'someone else holds the lock');

  const saved = await save(MEMBER, v, ['a']);
  assert.deepEqual([saved.outcome, Number(saved.version)], ['saved', v + 1]);
  const stale = await save(MEMBER, v, ['b']);
  assert.deepEqual([stale.outcome, stale.version], ['conflict', null], 'stale expected version is rejected');
  await db.query('select release_workspace_lock($1, $2)', [MEMBER, WS2]);

  const row = (await all('select * from get_workspace($1)', [WS2]))[0];
  assert.deepEqual(row.data, { menus: ['a'] });
  assert.equal(row.updated_by, MEMBER);

  const log = await one(`select * from audit_log order by id desc limit 1`);
  assert.equal(log.action, 'update');
  assert.equal(log.user_id, MEMBER);
  assert.equal(log.user_email, 'member@aioapp.com');
});

test('workspace create / rename / delete', async () => {
  const created = await one(`select * from create_workspace($1, '  Brunch ', '{}'::jsonb, 16)`, [ADMIN]);
  assert.equal(created.name, 'Brunch');
  assert.equal(created.created_by, ADMIN);
  assert.equal((await one(`select * from audit_log order by id desc limit 1`)).action, 'create');

  await rejects(`select * from create_workspace($1, '  ', '{}'::jsonb, 16)`, [ADMIN], '22023');
  await rejects(`select rename_workspace($1, $2, '')`, [ADMIN, created.id], '22023');
  await rejects(`select rename_workspace($1, $2, 'X')`, [ADMIN, '99999999-0000-0000-0000-000000000000'], 'P0002');

  await db.query(`select rename_workspace($1, $2, 'Late brunch')`, [MEMBER, created.id]);
  const list = await all('select * from list_workspaces()');
  assert.equal(list[0].name, 'Late brunch', 'most recently updated first');
  assert.equal(list[0].updated_by, MEMBER);
  assert.equal('data' in list[0], false, 'list omits the heavy data blob');

  await db.query('select delete_workspace($1, $2)', [ADMIN, created.id]);
  const del = await one(`select * from audit_log order by id desc limit 1`);
  assert.deepEqual([del.action, del.user_id], ['delete', ADMIN]);
});

test('team: set_user_role and remove_user', async () => {
  const newbie = (await one(`select id from users where email = 'new.person@aioapp.com'`)).id;

  await rejects('select set_user_role($1, $2, $3)', [MEMBER, newbie, 'admin'], '42501');
  await rejects('select set_user_role($1, $2, $3)', [ADMIN, ADMIN, 'member'], '22023');
  await rejects('select set_user_role($1, $2, $3)', [ADMIN, newbie, 'owner'], '22023');
  await rejects('select set_user_role($1, $2, $3)', [ADMIN, GONE, 'admin'], 'P0002');

  await db.query('select set_user_role($1, $2, $3)', [ADMIN, newbie, 'admin']);
  assert.equal((await one('select get_role($1) as r', [newbie])).r, 'admin');

  const profiles = await all('select * from list_profiles()');
  assert.deepEqual(profiles.map((p) => p.email),
    ['admin@aioapp.com', 'member@aioapp.com', 'new.person@aioapp.com']);

  await rejects('select remove_user($1, $2)', [MEMBER, newbie], '42501');
  await rejects('select remove_user($1, $2)', [ADMIN, ADMIN], '22023');

  await db.query('select claim_workspace_lock($1, $2)', [MEMBER, WS1]);
  await db.query('select remove_user($1, $2)', [ADMIN, MEMBER]);
  assert.equal(await one('select * from profiles where id = $1', [MEMBER]), undefined, 'profile cascades');
  const ws1 = await one('select created_by, locked_by from workspaces where id = $1', [WS1]);
  assert.deepEqual(ws1, { created_by: null, locked_by: null }, 'references are nulled');
});

test('menu_api can only execute the API functions', async () => {
  await db.exec('set role menu_api');
  try {
    await rejects('select * from workspaces', [], '42501');
    await rejects(`update profiles set role = 'admin'`, [], '42501');
    await rejects(`select app_act_as($1)`, [ADMIN], '42501');
    const rows = await all('select * from list_workspaces()');
    assert.ok(rows.length >= 2);
    const me = await one(`select * from sign_in('entra-admin', 'admin@aioapp.com')`);
    assert.equal(me.role, 'admin');
  } finally {
    await db.exec('reset role');
  }
});
