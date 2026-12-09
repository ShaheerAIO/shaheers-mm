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

export interface SignedUploadRequest {
  name: string;
  folder: string;
  fileType: string;
}

/**
 * Everything the app needs from a server. Methods act as the signed-in user —
 * the server derives the caller from the session, never from an argument — and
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

  /** Returns the raw response envelope; categoryImageUpload validates it. */
  getSignedUploadUrl(request: SignedUploadRequest): Promise<unknown>;
}
