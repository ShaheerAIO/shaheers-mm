// Runs schema.sql and the Supabase import against an in-process Postgres
// (PGlite), then exercises every function the API will call.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const sql = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

const ADMIN = '00000000-0000-0000-0000-00000000000a';
const MEMBER = '00000000-0000-0000-0000-00000000000b';
const DUP_OLD = '00000000-0000-0000-0000-00000000000c'; // older duplicate of MEMBER's email
const NO_EMAIL = '00000000-0000-0000-0000-00000000000d';
const GONE = '00000000-0000-0000-0000-00000000000e'; // in audit history only
const WS1 = '10000000-0000-0000-0000-000000000001';
const WS2 = '10000000-0000-0000-0000-000000000002';
const SHARE1 = '20000000-0000-0000-0000-000000000001';
const UNKNOWN = '99999999-9999-9999-9999-999999999999';

let db;
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
const all = async (q, p = []) => (await db.query(q, p)).rows;
const rejects = (q, p, code) =>
  assert.rejects(db.query(q, p), (e) => {
    assert.equal(e.code, code, e.message);
    return true;
  });

before(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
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
    insert into supabase_export.workspace_shares values
      ('${SHARE1}', 'imported-token', '${WS1}', 'Lunch then', '{"items":[0]}', 15, '${DUP_OLD}',
       now() - interval '1 day', now() + interval '9 days', null, true);
    insert into supabase_export.share_feedback values
      (7, '${SHARE1}', '${WS1}', 9007199254740993, 'Soup', 'Lunch', 'Pat', 'Too salty',
       now() - interval '1 day', now(), '${NO_EMAIL}', null, null, null, null, null, null),
      (8, '${SHARE1}', '${WS1}', null, null, null, null, 'Love it',
       now() - interval '1 hour', null, null, null, null, null, null, null, null),
      (9, '${SHARE1}', '${WS1}', null, null, 'Lunch', null, 'Drop it from these',
       now() - interval '30 minutes', null, null, 'modifier', '{5,6}', '{Sauce,Cheese}', 'Used by Soup',
       '{${SHARE1}/abc.png}', 'kiosk');
    insert into supabase_export.share_feedback_images values
      ('${SHARE1}/abc.png', '${SHARE1}', now() - interval '31 minutes');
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

test('import carries share links and feedback over', async () => {
  const share = await one('select * from workspace_shares where id = $1', [SHARE1]);
  assert.equal(share.token, 'imported-token', 'token kept so sent links keep working');
  assert.equal(share.created_by, MEMBER, 'creator remapped through user_map');
  assert.deepEqual(share.snapshot, { items: [0] });

  const fb = await all('select id, item_id, resolved_by, resolved_at from share_feedback order by id');
  assert.deepEqual(fb.map((f) => [Number(f.id), f.item_id === null ? null : String(f.item_id), f.resolved_by]),
    [[7, '9007199254740993', null], [8, null, null], [9, null, null]],
    'ids and bigint item ids kept; email-less resolver nulled');
  assert.ok(fb[0].resolved_at, 'resolved_at kept');

  const targets = await all(
    'select id, target_kind, target_ids::text as ids, target_labels, context, image_keys from share_feedback order by id');
  assert.deepEqual(targets.map((t) => [Number(t.id), t.target_kind, t.ids, t.target_labels]), [
    [7, 'item', '{9007199254740993}', ['Soup']],
    [8, 'general', '{}', []],
    [9, 'modifier', '{5,6}', ['Sauce', 'Cheese']],
  ], 'older rows without targets are derived from item_id');
  assert.equal(targets[2].context, 'Used by Soup');
  assert.deepEqual((await all('select source from share_feedback order by id')).map((f) => f.source), [null, null, 'kiosk']);
  const key = `ops-menu-manager/feedback/${SHARE1}/abc.png`;
  assert.deepEqual(targets[2].image_keys, [key], 'Supabase Storage keys gain the S3 prefix');
  assert.deepEqual(await all('select key, share_id from share_feedback_images'), [{ key, share_id: SHARE1 }]);

  const snap = await one(`select * from get_workspace_share('imported-token')`);
  assert.equal(snap.show_optional_modifiers, true);
  assert.equal(snap.workspace_name, 'Lunch then');

  const next = await one(`insert into share_feedback (share_id, workspace_id, note) values ($1, $2, 'probe') returning id`,
    [SHARE1, WS1]);
  assert.equal(Number(next.id), 10, 'identity sequence continues after imported ids');
  await db.query(`delete from share_feedback where note = 'probe'`);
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

test('shares: create, list, read by token, revoke, expire', async () => {
  const created = await one('select * from create_workspace_share($1, $2)', [MEMBER, WS1]);
  assert.match(created.token, /^[A-Za-z0-9_-]{43}$/, '32 random bytes as unpadded base64url');
  assert.equal(created.workspace_id, WS1);
  assert.equal('snapshot' in created, false, 'create returns no snapshot blob');
  const days = (new Date(created.expires_at) - new Date(created.created_at)) / 86400000;
  assert.equal(Math.round(days), 10);
  assert.equal((await one('select created_by from workspace_shares where id = $1', [created.id])).created_by, MEMBER);

  const ws = (await all('select * from get_workspace($1)', [WS1]))[0];
  const snap = await one('select * from get_workspace_share($1)', [created.token]);
  assert.deepEqual(snap.snapshot, ws.data, 'snapshot copied server-side from workspaces.data');
  assert.equal(snap.workspace_name, ws.name);
  assert.equal(snap.schema_version, ws.schema_version);

  assert.equal(snap.show_optional_modifiers, false, 'optional modifiers start hidden unless asked for');

  const second = await one('select * from create_workspace_share($1, $2, true)', [ADMIN, WS1]);
  assert.equal((await one('select * from get_workspace_share($1)', [second.token])).show_optional_modifiers, true);
  assert.notEqual(second.token, created.token);
  const list = await all('select * from list_workspace_shares($1, $2)', [ADMIN, WS1]);
  assert.deepEqual(list.slice(0, 2).map((s) => s.id), [second.id, created.id], 'newest first');
  assert.ok(list.every((s) => !('snapshot' in s)), 'list omits the snapshot blob');
  assert.deepEqual(list.slice(0, 2).map((s) => s.show_optional_modifiers), [true, false]);
  assert.deepEqual(await all('select * from list_workspace_shares($1, $2)', [ADMIN, WS2]), []);

  await rejects('select * from create_workspace_share($1, $2)', [ADMIN, UNKNOWN], 'P0002');
  assert.deepEqual(await all(`select * from get_workspace_share('no-such-token')`), []);
  assert.deepEqual(await all('select * from get_workspace_share(null)'), []);

  await db.query('select revoke_workspace_share($1, $2)', [ADMIN, second.id]);
  const revokedAt = (await one('select revoked_at from workspace_shares where id = $1', [second.id])).revoked_at;
  assert.ok(revokedAt);
  assert.deepEqual(await all('select * from get_workspace_share($1)', [second.token]), [], 'revoked link shows nothing');
  await db.query('select revoke_workspace_share($1, $2)', [MEMBER, second.id]);
  assert.equal(
    (await one('select revoked_at from workspace_shares where id = $1', [second.id])).revoked_at.getTime(),
    revokedAt.getTime(), 'revoking again keeps the original revoked_at');

  await db.query(`update workspace_shares set expires_at = now() - interval '1 second' where id = $1`, [created.id]);
  assert.deepEqual(await all('select * from get_workspace_share($1)', [created.token]), [], 'expired link shows nothing');
  await rejects('select add_share_feedback($1, null, null, null, null, $2)', [created.token, 'hi'], 'P0002');
  await rejects('select add_share_feedback($1, null, null, null, null, $2)', [second.token, 'hi'], 'P0002');
  await rejects(`select add_share_feedback('no-such-token', null, null, null, null, 'hi')`, [], 'P0002');
});

test('shares: anonymous feedback is validated and capped; team lists and resolves it', async () => {
  const { token, id: shareId } = await one('select * from create_workspace_share($1, $2)', [ADMIN, WS2]);
  const add = (note, extra = {}) =>
    db.query('select add_share_feedback($1, $2, $3, $4, $5, $6)', [
      token, extra.itemId ?? null, extra.itemName ?? null, extra.menuName ?? null, extra.clientName ?? null, note,
    ]);

  await add('  Needs a vegan option  ', {
    itemId: 42, itemName: 'x'.repeat(250), menuName: 'm'.repeat(250), clientName: `  ${'c'.repeat(150)}  `,
  });
  await add('General note', { clientName: '   ' });
  await rejects('select add_share_feedback($1, null, null, null, null, $2)', [token, '   '], '22023');
  await rejects('select add_share_feedback($1, null, null, null, null, null)', [token], '22023');
  await rejects('select add_share_feedback($1, null, null, null, null, $2)', [token, 'n'.repeat(2001)], '22023');
  await add('n'.repeat(2000));

  const notes = await all('select * from list_share_feedback($1, $2)', [MEMBER, WS2]);
  assert.equal(notes.length, 3);
  const vegan = notes.find((n) => n.note === 'Needs a vegan option');
  assert.ok(vegan, 'note is trimmed');
  assert.equal(Number(vegan.item_id), 42);
  assert.equal(vegan.item_name.length, 200);
  assert.equal(vegan.menu_name.length, 200);
  assert.equal(vegan.client_name, 'c'.repeat(100), 'client name trimmed then capped');
  assert.equal(vegan.share_id, shareId);
  assert.equal(vegan.workspace_id, WS2);
  assert.equal(notes.find((n) => n.note === 'General note').client_name, null, 'blank client name stored as null');
  assert.equal('resolved_by' in vegan, false);

  await db.query('select set_share_feedback_resolved($1, $2, true)', [MEMBER, vegan.id]);
  let row = await one('select resolved_at, resolved_by from share_feedback where id = $1', [vegan.id]);
  assert.ok(row.resolved_at);
  assert.equal(row.resolved_by, MEMBER, 'resolver is the caller');
  await db.query('select set_share_feedback_resolved($1, $2, false)', [ADMIN, vegan.id]);
  row = await one('select resolved_at, resolved_by from share_feedback where id = $1', [vegan.id]);
  assert.deepEqual(row, { resolved_at: null, resolved_by: null });
  await rejects('select set_share_feedback_resolved($1, $2, true)', [ADMIN, 999999], 'P0002');

  await db.query(`insert into share_feedback (share_id, workspace_id, note)
                  select $1, $2, 'filler' from generate_series(1, 497)`, [shareId, WS2]);
  await rejects('select add_share_feedback($1, null, null, null, null, $2)', [token, 'one too many'], '22023');
  assert.equal(Number((await one('select count(*) as n from share_feedback where share_id = $1', [shareId])).n), 500);
});

test('shares: notes on categories, modifiers, options and several items at once', async () => {
  const { token } = await one('select * from create_workspace_share($1, $2)', [ADMIN, WS2]);
  const add = (note, t = {}) =>
    db.query('select add_share_feedback($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)', [
      token, t.itemId ?? null, t.itemName ?? null, t.menuName ?? null, null, note,
      t.kind ?? null, t.ids ?? null, t.labels ?? null, t.context ?? null, t.images ?? null,
    ]);

  await add('Rename', { kind: 'category', ids: [3], labels: ['Burgers'], context: `  ${'c'.repeat(1200)}  ` });
  await add('Raise $1', { kind: 'item', ids: [1, 2, 3], labels: ['A', 'B', 'C'], menuName: 'Lunch' });
  await add('One item', { kind: 'item', ids: [9], labels: ['L'.repeat(300)] });
  await add('Remove', { kind: 'option', ids: [7], labels: ['Ketchup'], context: '   ' });
  await add('Old style', { itemId: 4, itemName: null });

  const notes = await all('select * from list_share_feedback($1, $2)', [ADMIN, WS2]);
  const by = (n) => notes.find((x) => x.note === n);
  assert.equal(by('Rename').target_kind, 'category');
  assert.equal(by('Rename').item_id, null);
  assert.equal(by('Rename').context, 'c'.repeat(1000), 'context trimmed and capped');
  assert.deepEqual(by('Raise $1').target_ids.map(String), ['1', '2', '3']);
  assert.deepEqual(by('Raise $1').target_labels, ['A', 'B', 'C']);
  assert.equal(by('Raise $1').item_id, null, 'bulk notes leave item_id empty');
  assert.equal(String(by('One item').item_id), '9', 'single-item notes keep item_id');
  assert.equal(by('One item').item_name, 'L'.repeat(200));
  assert.equal(by('One item').target_labels[0].length, 200, 'labels capped');
  assert.equal(by('Remove').context, null, 'blank context stored as null');
  assert.equal(by('Old style').target_kind, 'item', 'six-argument form still derives an item note');
  assert.deepEqual(by('Old style').target_labels, ['']);
  assert.deepEqual(by('Old style').image_keys, []);

  for (const [t, why] of [
    [{ kind: 'dish', ids: [1], labels: ['x'] }, 'unknown kind'],
    [{ kind: 'general', ids: [1], labels: [] }, 'general with targets'],
    [{ kind: 'category', ids: [], labels: [] }, 'no targets'],
    [{ kind: 'category', labels: ['x'] }, 'kind without ids'],
    [{ kind: 'item', ids: [1, null], labels: ['a', 'b'] }, 'null id'],
    [{ kind: 'item', ids: [1], labels: [null] }, 'null label'],
    [{ kind: 'item', ids: Array.from({ length: 101 }, (_, i) => i), labels: [] }, '101 targets'],
    [{ kind: 'item', ids: [1], labels: Array(101).fill('x') }, '101 labels'],
  ]) {
    await assert.rejects(add('x', t), (e) => e.code === '22023', why);
  }
  await add('Max targets', { kind: 'item', ids: Array.from({ length: 100 }, (_, i) => i + 1), labels: [] });
});

test('shares: a note records the screen it came from', async () => {
  const { token, id } = await one('select * from create_workspace_share($1, $2)', [ADMIN, WS2]);
  const add = (note, source) =>
    db.query(`select add_share_feedback($1, null, null, null, null, $2, p_source => $3)`, [token, note, source]);
  for (const s of ['pos', 'kiosk', 'both', null]) await add(`from ${s}`, s);
  await assert.rejects(add('x', 'web'), (e) => e.code === '22023');
  await db.query(`select add_share_feedback($1, null, null, null, null, 'old client', 'general', null, null, null, null)`, [token]);
  const notes = (await all('select * from list_share_feedback($1, $2)', [ADMIN, WS2])).filter((n) => n.share_id === id);
  assert.deepEqual(Object.fromEntries(notes.map((n) => [n.note, n.source])),
    { 'from pos': 'pos', 'from kiosk': 'kiosk', 'from both': 'both', 'from null': null, 'old client': null });
});

test('shares: feedback images are recorded per share, capped and only attachable to their share', async () => {
  const a = await one('select * from create_workspace_share($1, $2)', [ADMIN, WS2]);
  const b = await one('select * from create_workspace_share($1, $2)', [ADMIN, WS2]);
  const image = async (token, ext = 'png') => (await one('select add_share_feedback_image($1, $2) as k', [token, ext])).k;
  const note = (token, images) =>
    db.query(`select add_share_feedback($1, null, null, null, null, 'pic', 'general', null, null, null, $2)`, [token, images]);

  const k1 = await image(a.token, 'jpg');
  assert.match(k1, new RegExp(`^ops-menu-manager/feedback/${a.id}/[0-9a-f]{32}\\.jpg$`), 'key generated in SQL');
  const k2 = await image(a.token, 'webp');
  const foreign = await image(b.token);
  for (const ext of ['gif', 'svg', 'png/../x', null]) {
    await rejects('select add_share_feedback_image($1, $2)', [a.token, ext], '22023');
  }
  await rejects(`select add_share_feedback_image('no-such-token', 'png')`, [], 'P0002');

  await note(a.token, [k1, k2, k1]);
  const [row] = (await all('select * from list_share_feedback($1, $2)', [ADMIN, WS2])).filter((n) => n.share_id === a.id);
  assert.deepEqual(row.image_keys, [k1, k2], 'duplicates dropped, order kept');

  await assert.rejects(note(a.token, [foreign]), (e) => e.code === '22023', "another share's image");
  await assert.rejects(note(a.token, [`ops-menu-manager/feedback/${a.id}/made-up.png`]), (e) => e.code === '22023');
  await assert.rejects(note(a.token, ['ops-menu-manager/menu/x.png']), (e) => e.code === '22023');
  const six = [];
  for (let i = 0; i < 6; i++) six.push(await image(a.token));
  await assert.rejects(note(a.token, six), (e) => e.code === '22023', 'more than 5 images');

  // remove: only the unattached key, only with its own share's token.
  await db.query('select remove_share_feedback_image($1, $2)', [b.token, six[0]]);
  await db.query('select remove_share_feedback_image($1, $2)', [a.token, k1]);
  assert.equal((await all('select key from share_feedback_images where key = any($1)', [[six[0], k1]])).length, 2);
  await db.query('select remove_share_feedback_image($1, $2)', [a.token, six[0]]);
  assert.equal((await all('select key from share_feedback_images where key = $1', [six[0]])).length, 0);

  // 50 per share.
  const have = Number((await one('select count(*) as n from share_feedback_images where share_id = $1', [a.id])).n);
  for (let i = have; i < 50; i++) await image(a.token);
  await rejects('select add_share_feedback_image($1, $2)', [a.token, 'png'], '22023');
  await image(b.token);

  await db.query('select revoke_workspace_share($1, $2)', [ADMIN, b.id]);
  await rejects('select add_share_feedback_image($1, $2)', [b.token, 'png'], 'P0002');
});

test('schema.sql re-runs on a database with data, and upgrades notes written before targets', async () => {
  const before = await one('select count(*)::int as n, max(id) as m from share_feedback');
  await db.exec(sql('schema.sql'));
  const after = await one('select count(*)::int as n, max(id) as m from share_feedback');
  assert.deepEqual(after, before, 'nothing lost on re-run');

  // Rewind one database to the pre-targets shape, then upgrade it.
  const old = new PGlite({ extensions: { pgcrypto } });
  await old.exec(sql('schema.sql'));
  await old.exec(`
    drop table share_feedback_images;
    alter table share_feedback drop column target_kind, drop column target_ids, drop column target_labels,
      drop column context, drop column image_keys, drop column source;
    insert into users (id, email) values ('${ADMIN}', 'a@aioapp.com');
    insert into workspaces (id, name) values ('${WS1}', 'W');
    insert into workspace_shares (id, token, workspace_id, workspace_name, snapshot, schema_version)
      values ('${SHARE1}', 't', '${WS1}', 'W', '{}', 15);
    insert into share_feedback (share_id, workspace_id, item_id, item_name, note) values
      ('${SHARE1}', '${WS1}', 12, 'Fries', 'salty'),
      ('${SHARE1}', '${WS1}', null, null, 'nice');
  `);
  await old.exec(sql('schema.sql'));
  const rows = (await old.query(
    'select item_id, target_kind, target_ids::text as ids, target_labels, image_keys from share_feedback order by id')).rows;
  assert.deepEqual(rows.map((r) => [r.target_kind, r.ids, r.target_labels, r.image_keys]), [
    ['item', '{12}', ['Fries'], []],
    ['general', '{}', [], []],
  ]);
  await assert.rejects(old.query(`insert into share_feedback (share_id, workspace_id, note, target_kind)
                                  values ('${SHARE1}', '${WS1}', 'x', 'dish')`), (e) => e.code === '23514');
  await old.close();
});

test('share functions for the team reject an unknown or missing caller', async () => {
  const share = await one('select id from workspace_shares where revoked_at is null limit 1');
  const fb = await one('select id from share_feedback limit 1');
  for (const caller of [null, UNKNOWN]) {
    await rejects('select * from create_workspace_share($1, $2)', [caller, WS1], '42501');
    await rejects('select * from list_workspace_shares($1, $2)', [caller, WS1], '42501');
    await rejects('select revoke_workspace_share($1, $2)', [caller, share.id], '42501');
    await rejects('select * from list_share_feedback($1, $2)', [caller, WS1], '42501');
    await rejects('select set_share_feedback_resolved($1, $2, true)', [caller, fb.id], '42501');
  }
  assert.equal((await one('select revoked_at from workspace_shares where id = $1', [share.id])).revoked_at, null,
    'rejected revoke changed nothing');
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
    await rejects('select * from workspace_shares', [], '42501');
    await rejects('select * from share_feedback', [], '42501');
    await rejects(`select extensions.gen_random_bytes(8)`, [], '42501');
    const share = await one('select * from create_workspace_share($1, $2)', [ADMIN, WS1]);
    assert.equal((await all('select * from get_workspace_share($1)', [share.token])).length, 1);
    await db.query(`select add_share_feedback($1, null, null, null, null, 'via api')`, [share.token]);
    const key = (await one(`select add_share_feedback_image($1, 'png') as k`, [share.token])).k;
    await db.query(`select add_share_feedback($1, null, null, null, null, 'bulk', 'item', '{1,2}', '{a,b}', null, $2)`,
      [share.token, [key]]);
    await db.query('select remove_share_feedback_image($1, $2)', [share.token, 'nothing']);
    await rejects('select * from share_feedback_images', [], '42501');
    const rows = await all('select * from list_workspaces()');
    assert.ok(rows.length >= 2);
    const me = await one(`select * from sign_in('entra-admin', 'admin@aioapp.com')`);
    assert.equal(me.role, 'admin');
  } finally {
    await db.exec('reset role');
  }
});
