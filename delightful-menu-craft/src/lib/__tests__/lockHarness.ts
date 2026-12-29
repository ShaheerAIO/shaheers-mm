// Test harness for the edit lock: several simulated browser tabs, each with its
// own copy of workspaceSync + menuStore, talking to one shared in-process
// Postgres that runs the real aws/db/schema.sql.
//
// Fake timers drive both sides of the clock: PGlite reads time through Date, so
// once Date is faked, the database's now() advances with the app's timers and a
// "90 seconds later" staleness check means the same thing on both.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import type {
  Backend,
  LockState,
  ShareFeedbackRow,
  SharedSnapshotRow,
  ShareRow,
  WorkspaceMeta,
  WorkspaceRow,
} from '@/lib/backend';
import type { Menu } from '@/types/menu';

export interface TestUser {
  id: string;
  email: string;
  role: 'admin' | 'member';
}

const SCHEMA = readFileSync(path.resolve(__dirname, '../../../aws/db/schema.sql'), 'utf8');

export async function createDb(): Promise<{ db: PGlite; users: Record<'admin' | 'alice' | 'bob', TestUser> }> {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(SCHEMA);
  const signIn = async (email: string, role: 'admin' | 'member'): Promise<TestUser> => {
    const { rows } = await db.query<{ id: string }>('select id from sign_in($1, $2)', [`sub-${email}`, email]);
    await db.query('update profiles set role = $2 where id = $1', [rows[0].id, role]);
    return { id: rows[0].id, email, role };
  };
  return {
    db,
    users: {
      admin: await signIn('admin@aioapp.com', 'admin'),
      alice: await signIn('alice@aioapp.com', 'member'),
      bob: await signIn('bob@aioapp.com', 'member'),
    },
  };
}

/** Rows come back with bigint versions and Date timestamps; the app expects numbers and ISO strings. */
function normalize<T>(row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = typeof v === 'bigint' ? Number(v) : v instanceof Date ? v.toISOString() : v;
  }
  return out as T;
}

/** A Backend for one signed-in user, backed by the real SQL functions. */
export function pgBackend(db: PGlite, user: TestUser) {
  let offline = false;
  const rows = async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
    if (offline) throw new Error('Network request failed');
    try {
      const res = await db.query<Record<string, unknown>>(sql, params);
      return res.rows.map((r) => normalize<T>(r));
    } catch (e) {
      throw new Error((e as Error).message);
    }
  };
  const call = (sql: string, params: unknown[] = []) => rows(sql, params).then(() => undefined);

  const backend: Backend = {
    isConfigured: true,
    authRedirectError: null,
    auth: {
      getUser: async () => ({ id: user.id, email: user.email }),
      onUserChange: () => () => {},
      signInWithMicrosoft: async () => ({ error: null }),
      signOut: async () => {},
    },
    getMyRole: async () => (await rows<{ r: 'admin' | 'member' }>('select get_role($1) as r', [user.id]))[0].r,
    listWorkspaces: () => rows<WorkspaceMeta>('select * from list_workspaces()'),
    getWorkspace: async (id) => {
      const [row] = await rows<WorkspaceRow>('select * from get_workspace($1)', [id]);
      if (!row) throw new Error('Workspace not found');
      return row;
    },
    createWorkspace: async (name, data, schemaVersion) =>
      (await rows<WorkspaceMeta>('select * from create_workspace($1, $2, $3, $4)', [user.id, name, data, schemaVersion]))[0],
    renameWorkspace: (id, name) => call('select rename_workspace($1, $2, $3)', [user.id, id, name]),
    deleteWorkspace: (id) => call('select delete_workspace($1, $2)', [user.id, id]),
    saveWorkspace: async (id, expected, data, schemaVersion) => {
      const [r] = await rows<{ outcome: 'saved' | 'conflict' | 'not_editor'; version: number | null }>(
        'select * from save_workspace($1, $2, $3, $4, $5)',
        [user.id, id, expected, data, schemaVersion],
      );
      return r.outcome === 'saved' ? { outcome: 'saved', version: r.version as number } : { outcome: r.outcome };
    },
    getWorkspaceVersion: async (id) => (await rows<{ v: number }>('select get_workspace_version($1) as v', [id]))[0].v,
    getLockState: async (id) => (await rows<LockState>('select * from get_lock_state($1)', [id]))[0] ?? null,
    claimLock: async (id, staleAfterMs) =>
      (await rows<{ won: boolean }>('select claim_workspace_lock($1, $2, $3::interval) as won', [
        user.id, id, `${staleAfterMs} milliseconds`,
      ]))[0].won,
    releaseLock: (id) => call('select release_workspace_lock($1, $2)', [user.id, id]),
    heartbeatLock: (id) => call('select heartbeat_workspace_lock($1, $2)', [user.id, id]),
    requestForceTakeover: (id) => call('select request_force_takeover($1, $2)', [user.id, id]),
    forceClaimLock: (id) => call('select force_claim_workspace_lock($1, $2)', [user.id, id]),
    listProfiles: () => rows('select * from list_profiles()'),
    setUserRole: (u, role) => call('select set_user_role($1, $2, $3)', [user.id, u, role]),
    removeUser: (u) => call('select remove_user($1, $2)', [user.id, u]),
    createShare: async (id, showOptional) =>
      (await rows<ShareRow>('select * from create_workspace_share($1, $2, $3)', [user.id, id, showOptional]))[0],
    listShares: (id) => rows<ShareRow>('select * from list_workspace_shares($1, $2)', [user.id, id]),
    revokeShare: (id) => call('select revoke_workspace_share($1, $2)', [user.id, id]),
    getSharedSnapshot: async (token) =>
      (await rows<SharedSnapshotRow>('select * from get_workspace_share($1)', [token]))[0] ?? null,
    addShareFeedback: (token, f) =>
      call('select add_share_feedback($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)', [
        token, f.itemId, f.itemName, f.menuName, f.clientName, f.note,
        f.targetKind ?? null, f.targetIds ?? null, f.targetLabels ?? null, f.context ?? null, f.imageKeys ?? null,
        f.source ?? null,
      ]),
    uploadShareFeedbackImage: async (token) => {
      const key = (await rows<{ k: string }>(`select add_share_feedback_image($1, 'png') as k`, [token]))[0].k;
      return { key, url: `https://assets.test/${key}` };
    },
    listShareFeedback: async (id) =>
      (await rows<Omit<ShareFeedbackRow, 'image_urls'>>('select * from list_share_feedback($1, $2)', [user.id, id]))
        .map((r) => ({ ...r, image_urls: r.image_keys.map((k) => `https://assets.test/${k}`) })),
    setShareFeedbackResolved: (id, resolved) =>
      call('select set_share_feedback_resolved($1, $2, $3)', [user.id, id, resolved]),
    getSignedUploadUrl: async () => ({}),
  };

  return {
    backend,
    setOffline: (value: boolean) => {
      offline = value;
    },
  };
}

type Toast = { kind: 'info' | 'error' | 'success' | 'default'; message: string };

/**
 * One simulated browser tab. Each call gets fresh module instances, so tabs
 * share nothing but the database — like real tabs.
 */
export async function openTab(db: PGlite, user: TestUser, label = user.email.split('@')[0]) {
  const { backend, setOffline } = pgBackend(db, user);
  const toasts: Toast[] = [];
  const push = (kind: Toast['kind']) => (message: unknown) => {
    toasts.push({ kind, message: String(message) });
  };
  const toast = Object.assign(push('default'), {
    info: push('info'),
    error: push('error'),
    success: push('success'),
    dismiss: () => {},
  });

  vi.resetModules();
  vi.doMock('@/lib/backend', () => ({ backend }));
  vi.doMock('sonner', () => ({ toast, Toaster: () => null }));

  // Capture this tab's pagehide handler instead of letting it join the shared
  // window, so "close this tab" can be simulated for one tab only.
  let pagehide: (() => void) | null = null;
  const realAdd = window.addEventListener.bind(window);
  const spy = vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, handler: () => void, opts?: unknown) => {
    if (type === 'pagehide') pagehide = handler;
    else realAdd(type, handler as EventListener, opts as AddEventListenerOptions);
  }) as typeof window.addEventListener);
  const sync = await import('@/lib/workspaceSync');
  const { useMenuStore } = await import('@/store/menuStore');
  spy.mockRestore();

  let menuSeq = 0;
  return {
    label,
    user,
    sync,
    store: useMenuStore,
    toasts,
    setOffline,
    session: () => sync.useWorkspaceSession.getState(),
    isEditor: () => sync.useWorkspaceSession.getState().isEditor,
    /** Make a data edit the way the UI would; autosave picks it up after 1.5s. */
    edit: (name = `${label}-edit-${++menuSeq}`) => {
      useMenuStore.getState().addMenu({ id: Date.now() * 1000 + menuSeq, menuName: name } as Menu);
      return name;
    },
    menuNames: () => useMenuStore.getState().menus.map((m) => m.menuName),
    /** The browser firing pagehide as the tab closes. */
    close: () => pagehide?.(),
    lastToast: () => toasts[toasts.length - 1]?.message ?? null,
  };
}

export type Tab = Awaited<ReturnType<typeof openTab>>;

/** Advance the shared clock (app timers and database now()) and let async work settle. */
export async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
}

/** Simulated user activity (mouse move) on the shared window. */
export function activity() {
  window.dispatchEvent(new Event('mousemove'));
}

export async function savedMenuNames(db: PGlite, workspaceId: string): Promise<string[]> {
  const { rows } = await db.query<{ data: { menus?: { menuName: string }[] } }>(
    'select data from workspaces where id = $1',
    [workspaceId],
  );
  return (rows[0]?.data.menus ?? []).map((m) => m.menuName);
}

export async function lockHolder(db: PGlite, workspaceId: string): Promise<string | null> {
  const { rows } = await db.query<{ locked_by: string | null }>('select locked_by from workspaces where id = $1', [workspaceId]);
  return rows[0]?.locked_by ?? null;
}
