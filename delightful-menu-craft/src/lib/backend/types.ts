export type UserRole = 'admin' | 'member';

export interface AppUser {
  id: string;
  email: string | null;
}

/** Lightweight row used by the project picker (no heavy `data` blob). */
export interface WorkspaceMeta {
  id: string;
  name: string;
  version: number;
  updated_at: string;
  updated_by: string | null;
  created_by: string | null;
  locked_by: string | null;
  locked_by_email: string | null;
  locked_at: string | null;
}

export interface WorkspaceRow extends WorkspaceMeta {
  data: unknown;
  schema_version: number | null;
}

export interface LockState {
  locked_by: string | null;
  locked_by_email: string | null;
  locked_at: string | null;
  force_takeover_by: string | null;
}

export interface ProfileRow {
  id: string;
  email: string | null;
  role: UserRole;
  created_at: string;
}

export type SaveResult =
  | { outcome: 'saved'; version: number }
  /** The caller holds the lock but the row moved past `expectedVersion`. */
  | { outcome: 'conflict' }
  /** Someone else holds the lock; nothing was written. */
  | { outcome: 'not_editor' };

/** A client preview link, without its snapshot blob. */
export interface ShareRow {
  id: string;
  token: string;
  workspace_id: string;
  workspace_name: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  /** The link's kiosk preview starts with optional modifiers on the item page. */
  show_optional_modifiers: boolean;
}

/** What a link's holder sees: the frozen copy of the workspace. */
export interface SharedSnapshotRow {
  workspace_name: string;
  snapshot: unknown;
  schema_version: number;
  expires_at: string;
  show_optional_modifiers: boolean;
}

/** What a feedback note is about. `general` has no target ids. */
export type FeedbackTargetKind = 'item' | 'category' | 'modifier' | 'option' | 'general';

/** Preview screen a note came from; `both` = a bulk request picked on both. */
export type FeedbackSource = 'pos' | 'kiosk' | 'both';

export interface ShareFeedbackRow {
  id: number;
  share_id: string;
  workspace_id: string;
  /** Set for single-item notes only (bulk notes use target_ids). */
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
  /** Public URLs for image_keys, built by the backend. */
  image_urls: string[];
  /** Null on notes left before the screen was recorded. */
  source: FeedbackSource | null;
}

export interface NewShareFeedback {
  /** The item for single-item notes; null otherwise. */
  itemId: number | null;
  itemName: string | null;
  menuName: string | null;
  clientName: string | null;
  note: string;
  /** Omitted: derived from itemId (item or general), as before. */
  targetKind?: FeedbackTargetKind;
  targetIds?: number[];
  targetLabels?: string[];
  context?: string | null;
  /** Keys from uploadShareFeedbackImage on the same link; at most 5. */
  imageKeys?: string[];
  source?: FeedbackSource;
}

export interface UploadedFeedbackImage {
  key: string;
  url: string;
}

export interface SignedUploadRequest {
  name: string;
  folder: string;
  fileType: string;
}

/**
 * Everything the app needs from a server. Methods act as the signed-in user —
 * the server derives the caller from the session, never from an argument —
 * except getSharedSnapshot, addShareFeedback and uploadShareFeedbackImage,
 * which work signed out. All
 * throw an Error with a user-readable message on failure. Each data method
 * maps to one function in aws/db/schema.sql.
 */
export interface Backend {
  /** False when env config is missing; the Login page explains instead of failing. */
  isConfigured: boolean;
  /** Error the identity provider sent back on the sign-in redirect, if any. */
  authRedirectError: string | null;

  auth: {
    /** The signed-in user from the local session; no network round-trip. */
    getUser(): Promise<AppUser | null>;
    /** Called on sign-in, sign-out and token refresh. Returns an unsubscribe. */
    onUserChange(callback: (user: AppUser | null) => void): () => void;
    /** Starts the Microsoft redirect; resolves only if it could not start. */
    signInWithMicrosoft(redirectTo: string): Promise<{ error: string | null }>;
    signOut(): Promise<void>;
  };

  getMyRole(): Promise<UserRole | null>;

  listWorkspaces(): Promise<WorkspaceMeta[]>;
  getWorkspace(id: string): Promise<WorkspaceRow>;
  createWorkspace(name: string, data: unknown, schemaVersion: number): Promise<WorkspaceMeta>;
  renameWorkspace(id: string, name: string): Promise<void>;
  deleteWorkspace(id: string): Promise<void>;
  /** Writes only if the caller holds the lock and the row is still at `expectedVersion`. */
  saveWorkspace(id: string, expectedVersion: number, data: unknown, schemaVersion: number): Promise<SaveResult>;
  getWorkspaceVersion(id: string): Promise<number>;

  getLockState(id: string): Promise<LockState | null>;
  /** Claims a free, own or stale (older than `staleAfterMs`) lock; drops the caller's other locks. */
  claimLock(id: string, staleAfterMs: number): Promise<boolean>;
  releaseLock(id: string): Promise<void>;
  heartbeatLock(id: string): Promise<void>;
  /** Admin only: signals the current editor's tab to flush and release. */
  requestForceTakeover(id: string): Promise<void>;
  /** Admin only: takes the lock unconditionally. */
  forceClaimLock(id: string): Promise<void>;

  listProfiles(): Promise<ProfileRow[]>;
  setUserRole(userId: string, role: UserRole): Promise<void>;
  removeUser(userId: string): Promise<void>;

  /** Snapshots the workspace's current saved data into a new 10-day link. */
  createShare(workspaceId: string, showOptionalModifiers: boolean): Promise<ShareRow>;
  /** Newest first. */
  listShares(workspaceId: string): Promise<ShareRow[]>;
  /** Idempotent. */
  revokeShare(shareId: string): Promise<void>;
  /** No sign-in needed. Null when the token is unknown, revoked or expired. */
  getSharedSnapshot(token: string): Promise<SharedSnapshotRow | null>;
  /** No sign-in needed. The server trims and length-caps the input. */
  addShareFeedback(token: string, feedback: NewShareFeedback): Promise<void>;
  /**
   * No sign-in needed. Stores one JPEG/PNG/WebP (≤ 5 MB) for a later note on
   * the same link; the server picks the key and caps images per link.
   */
  uploadShareFeedbackImage(token: string, file: Blob, contentType: string): Promise<UploadedFeedbackImage>;
  /** Feedback across all of the workspace's links, newest first. */
  listShareFeedback(workspaceId: string): Promise<ShareFeedbackRow[]>;
  /** Records the caller as the resolver; `false` reopens the note. */
  setShareFeedbackResolved(id: number, resolved: boolean): Promise<void>;

  /** Returns the raw response envelope; categoryImageUpload validates it. */
  getSignedUploadUrl(request: SignedUploadRequest): Promise<unknown>;
}
