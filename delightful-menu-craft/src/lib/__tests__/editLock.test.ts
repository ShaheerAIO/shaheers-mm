// The single-editor lock, end to end: real workspaceSync in several simulated
// tabs against the real aws/db/schema.sql. See lockHarness.ts for how time works.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { createFreshWorkspaceData, STORE_VERSION } from '@/store/menuStore';
import { activity, advance, createDb, lockHolder, openTab, savedMenuNames, type Tab, type TestUser } from './lockHarness';

const TICK = 8_000; // editor heartbeat
const POLL = 15_000; // viewer re-check
const STALE = 90_000; // ABANDONED_MS
const IDLE = 30 * 60_000;

let db: PGlite;
let users: Record<'admin' | 'alice' | 'bob', TestUser>;
let wsId: string;

async function createWorkspace(name: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(`select id from create_workspace($1, $2, $3, $4)`, [
    users.admin.id, name, createFreshWorkspaceData(), STORE_VERSION,
  ]);
  return rows[0].id;
}

async function tabOn(user: TestUser, id = wsId): Promise<Tab> {
  const tab = await openTab(db, user);
  await tab.sync.openWorkspace(id);
  return tab;
}

beforeEach(async () => {
  ({ db, users } = await createDb());
  wsId = await createWorkspace('Lunch');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
});

afterEach(async () => {
  vi.useRealTimers();
  await db.close();
});

describe('who gets to edit', () => {
  it('the first person to open a project edits; the next one views read-only', async () => {
    const alice = await tabOn(users.alice);
    const bob = await tabOn(users.bob);

    expect(alice.isEditor()).toBe(true);
    expect(alice.store.getState().isReadOnly).toBe(false);
    expect(bob.isEditor()).toBe(false);
    expect(bob.store.getState().isReadOnly).toBe(true);
    expect(bob.session().lockedByEmail).toBe('alice@aioapp.com');
    expect(bob.session().canTakeOver).toBe(false);
  });

  it('a live, active editor keeps the lock indefinitely', async () => {
    const alice = await tabOn(users.alice);
    const bob = await tabOn(users.bob);

    for (let minute = 0; minute < 20; minute++) {
      activity();
      await advance(60_000);
      expect(bob.session().canTakeOver, `minute ${minute}`).toBe(false);
    }
    await bob.sync.takeOver();
    expect(bob.isEditor()).toBe(false);
    expect(alice.isEditor()).toBe(true);
    expect(await lockHolder(db, wsId)).toBe(users.alice.id);
  });

  it('a viewer never saves, even if their store changes', async () => {
    await tabOn(users.alice);
    const bob = await tabOn(users.bob);
    bob.edit('Bob was here');
    await advance(5_000);
    expect(await savedMenuNames(db, wsId)).not.toContain('Bob was here');
  });

  it('when two viewers take over a freed lock at once, exactly one wins', async () => {
    const alice = await tabOn(users.alice);
    const bob = await tabOn(users.bob);
    const admin = await tabOn(users.admin);
    alice.sync.closeWorkspace();
    await advance(POLL);
    expect(bob.session().canTakeOver).toBe(true);
    expect(admin.session().canTakeOver).toBe(true);

    await Promise.all([bob.sync.takeOver(), admin.sync.takeOver()]);

    expect([bob.isEditor(), admin.isEditor()].filter(Boolean)).toHaveLength(1);
    const loser = bob.isEditor() ? admin : bob;
    expect(loser.lastToast()).toMatch(/Someone else just started editing/);
    expect(loser.store.getState().isReadOnly).toBe(true);
  });
});

describe('handing over', () => {
  it('closing the project frees the lock; the viewer takes over with the latest data', async () => {
    const alice = await tabOn(users.alice);
    const bob = await tabOn(users.bob);
    alice.edit('Brunch');
    await advance(2_000);

    alice.sync.closeWorkspace();
    await advance(POLL);
    expect(bob.session().canTakeOver).toBe(true);

    await bob.sync.takeOver();
    expect(bob.isEditor()).toBe(true);
    expect(bob.menuNames()).toContain('Brunch');
    bob.edit('Dinner');
    await advance(2_000);
    expect(await savedMenuNames(db, wsId)).toEqual(expect.arrayContaining(['Brunch', 'Dinner']));
  });

  it('closing the browser tab frees the lock', async () => {
    const alice = await tabOn(users.alice);
    const bob = await tabOn(users.bob);
    alice.close();
    await advance(POLL);
    expect(await lockHolder(db, wsId)).toBe(null);
    expect(bob.session().canTakeOver).toBe(true);
  });

  it('signing out frees the lock', async () => {
    const alice = await tabOn(users.alice);
    await alice.sync.leaveWorkspace();
    expect(await lockHolder(db, wsId)).toBe(null);
  });

  it('opening another project in the same tab frees the first one', async () => {
    const dinner = await createWorkspace('Dinner');
    const alice = await tabOn(users.alice);
    await alice.sync.openWorkspace(dinner);
    expect(await lockHolder(db, wsId)).toBe(null);
    expect(await lockHolder(db, dinner)).toBe(users.alice.id);
  });

  it('an edit made right before closing the project is still saved', async () => {
    const alice = await tabOn(users.alice);
    alice.edit('Last-second change');
    alice.sync.closeWorkspace();
    await advance(5_000);
    expect(await savedMenuNames(db, wsId)).toContain('Last-second change');
    expect(await lockHolder(db, wsId)).toBe(null);
  });

  it('an edit made right before switching projects is saved before the switch', async () => {
    const dinner = await createWorkspace('Dinner');
    const alice = await tabOn(users.alice);
    alice.edit('Before switching');
    await alice.sync.openWorkspace(dinner);
    expect(await savedMenuNames(db, wsId)).toContain('Before switching');
    expect(await lockHolder(db, wsId)).toBe(null);
    expect(await lockHolder(db, dinner)).toBe(users.alice.id);
  });

  it('an edit made right before signing out is saved before the lock is released', async () => {
    const alice = await tabOn(users.alice);
    alice.edit('Before sign-out');
    await alice.sync.leaveWorkspace();
    expect(await savedMenuNames(db, wsId)).toContain('Before sign-out');
    expect(await lockHolder(db, wsId)).toBe(null);
  });

  it('an edit made while a save is on the wire is saved too when closing', async () => {
    const alice = await tabOn(users.alice);
    alice.edit('First');
    await advance(1_600); // debounce fires; save starts
    alice.edit('Second');
    alice.sync.closeWorkspace();
    await advance(5_000);
    const saved = await savedMenuNames(db, wsId);
    expect(saved).toContain('First');
    expect(saved).toContain('Second');
  });
});

describe('the editor disappears (crash, sleep, network loss)', () => {
  it('the lock becomes claimable only after 90s without a heartbeat', async () => {
    const alice = await tabOn(users.alice);
    const bob = await tabOn(users.bob);
    await advance(TICK); // one successful heartbeat
    alice.setOffline(true);

    await advance(STALE - 10_000);
    expect(bob.session().canTakeOver).toBe(false);

    await advance(10_000 + POLL);
    expect(bob.session().canTakeOver).toBe(true);
    await bob.sync.takeOver();
    expect(bob.isEditor()).toBe(true);
  });

  it('when the old editor comes back it drops to viewer and is told why', async () => {
    const alice = await tabOn(users.alice);
    const bob = await tabOn(users.bob);
    alice.setOffline(true);
    await advance(STALE + POLL);
    await bob.sync.takeOver();

    alice.setOffline(false);
    await advance(TICK);
    expect(alice.isEditor()).toBe(false);
    expect(alice.store.getState().isReadOnly).toBe(true);
    expect(alice.lastToast()).toBe('bob@aioapp.com took over editing.');
  });

  it("the old editor's late save cannot overwrite the new editor's work", async () => {
    const alice = await tabOn(users.alice);
    const bob = await tabOn(users.bob);
    alice.setOffline(true);
    await advance(STALE + POLL);
    await bob.sync.takeOver();

    // Alice's laptop wakes up; she edits before her next 8s tick notices.
    await advance(TICK - ((STALE + POLL) % TICK) + 100);
    alice.setOffline(false);
    alice.edit('Stale edit from Alice');
    await advance(2_000);

    bob.edit('Bob edit');
    await advance(2_000);
    expect(bob.session().status).toBe('saved');
    const saved = await savedMenuNames(db, wsId);
    expect(saved).toContain('Bob edit');
    expect(saved).not.toContain('Stale edit from Alice');

    // Alice is told, drops to viewer, and sees what's actually saved.
    expect(alice.isEditor()).toBe(false);
    expect(alice.lastToast()).toBe('bob@aioapp.com took over editing.');
    expect(alice.menuNames()).not.toContain('Stale edit from Alice');
  });

  it('a short network blip keeps the lock, and edits made during it are saved afterwards', async () => {
    const alice = await tabOn(users.alice);
    alice.setOffline(true);
    alice.edit('Offline edit');
    await advance(30_000);
    expect(alice.session().status).toBe('error');

    alice.setOffline(false);
    await advance(TICK * 2);
    expect(alice.isEditor()).toBe(true);
    expect(await lockHolder(db, wsId)).toBe(users.alice.id);
    expect(await savedMenuNames(db, wsId)).toContain('Offline edit');
  });
});

describe('idle editors', () => {
  it('an editor idle for 30 minutes releases the lock', async () => {
    const alice = await tabOn(users.alice);
    const bob = await tabOn(users.bob);
    await advance(IDLE + TICK);
    expect(alice.isEditor()).toBe(false);
    expect(alice.lastToast()).toBe('Editing released after inactivity.');
    expect(await lockHolder(db, wsId)).toBe(null);
    await advance(POLL);
    expect(bob.session().canTakeOver).toBe(true);
  });

  it('activity resets the idle timer', async () => {
    const alice = await tabOn(users.alice);
    for (let i = 0; i < 12; i++) {
      await advance(5 * 60_000);
      activity();
    }
    expect(alice.isEditor()).toBe(true);
    expect(await lockHolder(db, wsId)).toBe(users.alice.id);
  });
});

describe('admin force take-over', () => {
  it("takes over from a live editor after flushing the editor's unsaved edit", async () => {
    const alice = await tabOn(users.alice);
    const admin = await tabOn(users.admin);
    alice.edit('Unsaved when admin arrived');

    const forcing = admin.sync.forceTakeOver();
    await advance(12_000);
    await forcing;

    expect(alice.isEditor()).toBe(false);
    expect(alice.lastToast()).toBe('An admin took over editing this project.');
    expect(admin.isEditor()).toBe(true);
    expect(admin.menuNames()).toContain('Unsaved when admin arrived');
    expect(await lockHolder(db, wsId)).toBe(users.admin.id);
  });

  it('takes over from an editor whose tab is gone', async () => {
    const alice = await tabOn(users.alice);
    const admin = await tabOn(users.admin);
    alice.setOffline(true);

    const forcing = admin.sync.forceTakeOver();
    await advance(12_000);
    await forcing;
    expect(admin.isEditor()).toBe(true);

    alice.setOffline(false);
    await advance(TICK);
    expect(alice.isEditor()).toBe(false);
  });

  it('is refused for members', async () => {
    const alice = await tabOn(users.alice);
    const bob = await tabOn(users.bob);

    const forcing = bob.sync.forceTakeOver();
    await advance(12_000);
    await forcing;

    expect(bob.lastToast()).toBe('Force take over failed: Admins only.');
    expect(bob.isEditor()).toBe(false);
    expect(alice.isEditor()).toBe(true);
    expect(await lockHolder(db, wsId)).toBe(users.alice.id);
  });
});

describe('one person, several tabs', () => {
  // Known gap: the lock is per user, not per tab.
  it.fails('the same project in two tabs has only one editor', async () => {
    const tab1 = await tabOn(users.alice);
    const tab2 = await tabOn(users.alice);
    await advance(TICK);
    expect([tab1.isEditor(), tab2.isEditor()].filter(Boolean)).toHaveLength(1);
  });

  it('starting to edit a second project ends editing of the first', async () => {
    const dinner = await createWorkspace('Dinner');
    const tab1 = await tabOn(users.alice);
    const tab2 = await tabOn(users.alice, dinner);
    expect(tab2.isEditor()).toBe(true);

    await advance(TICK);
    expect(tab1.isEditor()).toBe(false);
    expect(tab1.lastToast()).toBe('Someone took over editing.');
    expect(await lockHolder(db, wsId)).toBe(null);
  });
});

describe('save conflicts', () => {
  it('a save against a moved version is flagged, and Overwrite resolves it', async () => {
    const alice = await tabOn(users.alice);
    await db.query('update workspaces set version = version + 5 where id = $1', [wsId]);

    alice.edit('Mine');
    await advance(2_000);
    expect(alice.session().status).toBe('conflict');

    await alice.sync.overwriteConflict();
    expect(alice.session().status).toBe('saved');
    expect(await savedMenuNames(db, wsId)).toContain('Mine');
  });
});
