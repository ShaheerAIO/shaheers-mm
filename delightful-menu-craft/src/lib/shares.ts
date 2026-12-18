import { supabase } from '@/lib/supabase';

// Client preview links. The team (signed in) mints a frozen snapshot of a
// workspace; an unauthenticated client opens it by token and leaves feedback.
// Everything the client does goes through token-checked RPCs — `anon` has no
// table access (see the "Client preview links" section of supabase/schema.sql).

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

interface ShareRow {
  id: string;
  token: string;
  workspace_id: string;
  workspace_name: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

interface FeedbackRow {
  id: number;
  share_id: string;
  workspace_id: string;
  item_id: number | null;
  item_name: string | null;
  menu_name: string | null;
  client_name: string | null;
  note: string;
  created_at: string;
  resolved_at: string | null;
}

/** Share list columns — deliberately excludes the heavy `snapshot` blob. */
const SHARE_COLUMNS = 'id, token, workspace_id, workspace_name, created_at, expires_at, revoked_at';

const toShare = (r: ShareRow): WorkspaceShare => ({
  id: r.id,
  token: r.token,
  workspaceId: r.workspace_id,
  workspaceName: r.workspace_name,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  revokedAt: r.revoked_at,
});

const toFeedback = (r: FeedbackRow): ShareFeedback => ({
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
  const { data, error } = await supabase.rpc('create_workspace_share', { p_workspace: workspaceId });
  if (error) throw new Error(error.message);
  return toShare(data as ShareRow);
}

export async function listShares(workspaceId: string): Promise<WorkspaceShare[]> {
  const { data, error } = await supabase
    .from('workspace_shares')
    .select(SHARE_COLUMNS)
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return ((data ?? []) as ShareRow[]).map(toShare);
}

export async function revokeShare(shareId: string): Promise<void> {
  const { error } = await supabase.rpc('revoke_workspace_share', { p_share: shareId });
  if (error) throw new Error(error.message);
}

/** Public (anon) read. Null when the token is unknown, revoked, or expired. */
export async function getSharedSnapshot(token: string): Promise<SharedSnapshot | null> {
  const { data, error } = await supabase.rpc('get_workspace_share', { p_token: token });
  if (error) throw new Error(error.message);
  const row = (data as { workspace_name: string; snapshot: unknown; schema_version: number; expires_at: string }[] | null)?.[0];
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
  const { error } = await supabase.rpc('add_share_feedback', {
    p_token: token,
    p_item_id: f.itemId,
    p_item_name: f.itemName ?? null,
    p_menu_name: f.menuName ?? null,
    p_client_name: f.clientName ?? null,
    p_note: f.note,
  });
  if (error) throw new Error(error.message);
}

export async function listFeedback(workspaceId: string): Promise<ShareFeedback[]> {
  const { data, error } = await supabase
    .from('share_feedback')
    .select('id, share_id, workspace_id, item_id, item_name, menu_name, client_name, note, created_at, resolved_at')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return ((data ?? []) as FeedbackRow[]).map(toFeedback);
}

export async function setFeedbackResolved(id: number, resolved: boolean): Promise<void> {
  let resolvedBy: string | null = null;
  if (resolved) {
    const { data } = await supabase.auth.getUser();
    resolvedBy = data.user?.id ?? null;
  }
  const { error } = await supabase
    .from('share_feedback')
    .update({
      resolved_at: resolved ? new Date().toISOString() : null,
      resolved_by: resolvedBy,
    })
    .eq('id', id);
  if (error) throw new Error(error.message);
}
