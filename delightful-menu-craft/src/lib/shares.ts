import { backend, type ShareFeedbackRow, type ShareRow } from '@/lib/backend';

// Client preview links. The team (signed in) mints a frozen snapshot of a
// workspace; an unauthenticated client opens it by token and leaves feedback.
// Everything the client does goes through token-checked server functions —
// see the "Client preview links" sections of supabase/schema.sql and
// aws/db/schema.sql.

export interface WorkspaceShare {
  id: string;
  token: string;
  workspaceId: string;
  workspaceName: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

export interface ShareFeedback {
  id: number;
  shareId: string;
  workspaceId: string;
  itemId: number | null;
  itemName: string | null;
  menuName: string | null;
  clientName: string | null;
  note: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface SharedSnapshot {
  workspaceName: string;
  snapshot: unknown;
  schemaVersion: number;
  expiresAt: string;
}

const toShare = (r: ShareRow): WorkspaceShare => ({
  id: r.id,
  token: r.token,
  workspaceId: r.workspace_id,
  workspaceName: r.workspace_name,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  revokedAt: r.revoked_at,
});

const toFeedback = (r: ShareFeedbackRow): ShareFeedback => ({
  id: r.id,
  shareId: r.share_id,
  workspaceId: r.workspace_id,
  itemId: r.item_id,
  itemName: r.item_name,
  menuName: r.menu_name,
  clientName: r.client_name,
  note: r.note,
  createdAt: r.created_at,
  resolvedAt: r.resolved_at,
});

export function shareUrl(token: string): string {
  return `${window.location.origin}/share/${token}`;
}

/** Snapshot the workspace's current saved data into a new 10-day link. */
export async function createShare(workspaceId: string): Promise<WorkspaceShare> {
  return toShare(await backend.createShare(workspaceId));
}

export async function listShares(workspaceId: string): Promise<WorkspaceShare[]> {
  return (await backend.listShares(workspaceId)).map(toShare);
}

export async function revokeShare(shareId: string): Promise<void> {
  await backend.revokeShare(shareId);
}

/** Public (anon) read. Null when the token is unknown, revoked, or expired. */
export async function getSharedSnapshot(token: string): Promise<SharedSnapshot | null> {
  const row = await backend.getSharedSnapshot(token);
  if (!row) return null;
  return {
    workspaceName: row.workspace_name,
    snapshot: row.snapshot,
    schemaVersion: row.schema_version,
    expiresAt: row.expires_at,
  };
}

/** Public (anon) write. Server trims/caps input; itemId null = general feedback. */
export async function addFeedback(
  token: string,
  f: { itemId: number | null; itemName?: string; menuName?: string; clientName?: string; note: string },
): Promise<void> {
  await backend.addShareFeedback(token, {
    itemId: f.itemId,
    itemName: f.itemName ?? null,
    menuName: f.menuName ?? null,
    clientName: f.clientName ?? null,
    note: f.note,
  });
}

export async function listFeedback(workspaceId: string): Promise<ShareFeedback[]> {
  return (await backend.listShareFeedback(workspaceId)).map(toFeedback);
}

export async function setFeedbackResolved(id: number, resolved: boolean): Promise<void> {
  await backend.setShareFeedbackResolved(id, resolved);
}
