import { backend, type FeedbackSource, type FeedbackTargetKind, type ShareFeedbackRow, type ShareRow } from '@/lib/backend';
import { checkFeedbackImage } from '@/lib/feedbackImages';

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
  targetKind: r.target_kind,
  targetIds: r.target_ids,
  targetLabels: r.target_labels,
  context: r.context,
  imageUrls: r.image_urls,
  source: r.source,
});

export function shareUrl(token: string): string {
  return `${window.location.origin}/share/${token}`;
}

/** Snapshot the workspace's current saved data into a new 10-day link. */
export async function createShare(workspaceId: string, showOptionalModifiers: boolean): Promise<WorkspaceShare> {
  return toShare(await backend.createShare(workspaceId, showOptionalModifiers));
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
  await backend.addShareFeedback(token, {
    itemId: singleItem ? f.ids[0] : null,
    itemName: singleItem ? (f.labels[0] ?? null) : null,
    menuName: f.menuName ?? null,
    clientName: f.clientName ?? null,
    note: f.note,
    targetKind: f.kind,
    targetIds: f.ids,
    targetLabels: f.labels,
    context: f.context,
    imageKeys: f.imageKeys ?? [],
    source: f.source,
  });
}

/** Public (anon) upload of one image for a note on this link; returns its key. */
export async function uploadFeedbackImage(token: string, file: File): Promise<string> {
  const checked = await checkFeedbackImage(file);
  if ('error' in checked) throw new Error(checked.error);
  return (await backend.uploadShareFeedbackImage(token, file, checked.type)).key;
}

export async function listFeedback(workspaceId: string): Promise<ShareFeedback[]> {
  return (await backend.listShareFeedback(workspaceId)).map(toFeedback);
}

export async function setFeedbackResolved(id: number, resolved: boolean): Promise<void> {
  await backend.setShareFeedbackResolved(id, resolved);
}
