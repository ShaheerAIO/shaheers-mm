import { supabase } from '@/lib/supabase';
import { checkFeedbackImage } from '@/lib/feedbackImages';

// Client preview links. The team (signed in) mints a frozen snapshot of a
// workspace; an unauthenticated client opens it by token and leaves feedback.
// Everything the client does goes through token-checked RPCs — `anon` has no
// table access (see the "Client preview links" section of supabase/schema.sql).

/** What a feedback note is about. `general` has no target ids. */
export type FeedbackTargetKind = 'item' | 'category' | 'modifier' | 'option' | 'general';

/** Preview screen a note came from; `both` = a bulk request picked on both. */
export type FeedbackSource = 'pos' | 'kiosk' | 'both';

export interface WorkspaceShare {
  id: string;
  token: string;
  workspaceId: string;
  workspaceName: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  /** The link's kiosk preview starts with optional modifiers on the item page. */
  showOptionalModifiers: boolean;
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
  targetKind: FeedbackTargetKind;
  targetIds: number[];
  targetLabels: string[];
  /** Where the target sat when the note was left. */
  context: string | null;
  imageUrls: string[];
  /** Null on notes left before the screen was recorded. */
  source: FeedbackSource | null;
}

export interface SharedSnapshot {
  workspaceName: string;
  snapshot: unknown;
  schemaVersion: number;
  expiresAt: string;
  showOptionalModifiers: boolean;
}

interface ShareRow {
  id: string;
  token: string;
  workspace_id: string;
  workspace_name: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  show_optional_modifiers: boolean;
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
  target_kind: FeedbackTargetKind;
  target_ids: number[];
  /** Names at submit time, same order as target_ids. */
  target_labels: string[];
  /** Where the target sat at submit time (category, menu, items using it). */
  context: string | null;
  image_keys: string[];
  source: FeedbackSource | null;
}

/** Share list columns — deliberately excludes the heavy `snapshot` blob. */
const SHARE_COLUMNS = 'id, token, workspace_id, workspace_name, created_at, expires_at, revoked_at, show_optional_modifiers';
const FEEDBACK_COLUMNS =
  'id, share_id, workspace_id, item_id, item_name, menu_name, client_name, note, created_at, resolved_at, ' +
  'target_kind, target_ids, target_labels, context, image_keys, source';

/** Storage bucket for client feedback images (see supabase/schema.sql). */
const FEEDBACK_IMAGE_BUCKET = 'share-feedback';
const feedbackImageUrl = (key: string) =>
  supabase.storage.from(FEEDBACK_IMAGE_BUCKET).getPublicUrl(key).data.publicUrl;
const FEEDBACK_IMAGE_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const toShare = (r: ShareRow): WorkspaceShare => ({
  id: r.id,
  token: r.token,
  workspaceId: r.workspace_id,
  workspaceName: r.workspace_name,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  revokedAt: r.revoked_at,
  showOptionalModifiers: r.show_optional_modifiers,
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
  targetKind: r.target_kind,
  targetIds: r.target_ids,
  targetLabels: r.target_labels,
  context: r.context,
  imageUrls: r.image_keys.map(feedbackImageUrl),
  source: r.source,
});

export function shareUrl(token: string): string {
  return `${window.location.origin}/share/${token}`;
}

/** Snapshot the workspace's current saved data into a new 10-day link. */
export async function createShare(workspaceId: string, showOptionalModifiers: boolean): Promise<WorkspaceShare> {
  const { data, error } = await supabase.rpc('create_workspace_share', {
    p_workspace: workspaceId,
    p_show_optional: showOptionalModifiers,
  });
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
  const row = (data as { workspace_name: string; snapshot: unknown; schema_version: number; expires_at: string; show_optional_modifiers: boolean }[] | null)?.[0];
  if (!row) return null;
  return {
    workspaceName: row.workspace_name,
    snapshot: row.snapshot,
    schemaVersion: row.schema_version,
    expiresAt: row.expires_at,
    showOptionalModifiers: row.show_optional_modifiers,
  };
}

/**
 * Public (anon) write. Server trims/caps input. A single-item note also fills
 * itemId/itemName, which older readers of the feedback list rely on.
 */
export async function addFeedback(
  token: string,
  f: {
    kind: FeedbackTargetKind;
    ids: number[];
    labels: string[];
    context: string | null;
    menuName?: string;
    clientName?: string;
    note: string;
    imageKeys?: string[];
    source: FeedbackSource;
  },
): Promise<void> {
  const singleItem = f.kind === 'item' && f.ids.length === 1;
  const { error } = await supabase.rpc('add_share_feedback', {
    p_token: token,
    p_item_id: singleItem ? f.ids[0] : null,
    p_item_name: singleItem ? (f.labels[0] ?? null) : null,
    p_menu_name: f.menuName ?? null,
    p_client_name: f.clientName ?? null,
    p_note: f.note,
    p_target_kind: f.kind,
    p_target_ids: f.ids,
    p_target_labels: f.labels,
    p_context: f.context,
    p_image_keys: f.imageKeys ?? [],
    p_source: f.source,
  });
  if (error) throw new Error(error.message);
}

/**
 * Public (anon) upload of one image for a note on this link; returns its key.
 * The path comes from the database (checked token, per-link cap); the bucket's
 * insert policy accepts only such a path, and only once.
 */
export async function uploadFeedbackImage(token: string, file: File): Promise<string> {
  const checked = await checkFeedbackImage(file);
  if ('error' in checked) throw new Error(checked.error);
  const ext = FEEDBACK_IMAGE_EXT[checked.type];
  const { data: key, error } = await supabase.rpc('add_share_feedback_image', { p_token: token, p_ext: ext });
  if (error) throw new Error(error.message);
  const { error: uploadError } = await supabase.storage
    .from(FEEDBACK_IMAGE_BUCKET)
    .upload(key as string, file, { contentType: checked.type, upsert: false });
  if (uploadError) throw new Error(uploadError.message);
  return key as string;
}

export async function listFeedback(workspaceId: string): Promise<ShareFeedback[]> {
  const { data, error } = await supabase
    .from('share_feedback')
    .select(FEEDBACK_COLUMNS)
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return ((data ?? []) as unknown as FeedbackRow[]).map(toFeedback);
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
