import type { User } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured, oauthError } from '@/lib/supabase';
import type {
  AppUser,
  Backend,
  LockState,
  ProfileRow,
  ShareFeedbackRow,
  SharedSnapshotRow,
  ShareRow,
  UserRole,
  WorkspaceMeta,
  WorkspaceRow,
} from './types';

const META_COLS = 'id, name, version, updated_at, updated_by, created_by, locked_by, locked_by_email, locked_at';
/** Share list columns — deliberately excludes the heavy `snapshot` blob. */
const SHARE_COLS = 'id, token, workspace_id, workspace_name, created_at, expires_at, revoked_at, show_optional_modifiers';
const FEEDBACK_COLS =
  'id, share_id, workspace_id, item_id, item_name, menu_name, client_name, note, created_at, resolved_at, ' +
  'target_kind, target_ids, target_labels, context, image_keys, source';
/** Storage bucket for client feedback images (see supabase/schema.sql). */
const FEEDBACK_IMAGE_BUCKET = 'share-feedback';
const feedbackImageUrl = (key: string) =>
  supabase.storage.from(FEEDBACK_IMAGE_BUCKET).getPublicUrl(key).data.publicUrl;
const FEEDBACK_IMAGE_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const CLEARED_LOCK = {
  locked_by: null,
  locked_by_email: null,
  locked_at: null,
  force_takeover_by: null,
  force_takeover_at: null,
};

const toAppUser = (user: User | null | undefined): AppUser | null =>
  user ? { id: user.id, email: user.email ?? null } : null;

async function me(): Promise<AppUser> {
  const { data } = await supabase.auth.getSession();
  const user = toAppUser(data.session?.user);
  if (!user) throw new Error('Not signed in.');
  return user;
}

/** supabase-js hides a function's real message in error.context (the Response). */
async function fnErrorMessage(error: unknown, fallback: string): Promise<string> {
  const ctx = (error as { context?: Response } | null)?.context;
  if (ctx && typeof ctx.json === 'function') {
    try {
      const body = await ctx.json();
      if (body?.error) return String(body.error);
    } catch {
      /* body wasn't JSON */
    }
  }
  return (error as Error)?.message ?? fallback;
}

async function invoke(name: string, body: unknown): Promise<unknown> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error || (data as { error?: unknown } | null)?.error) {
    const message = (data as { error?: unknown } | null)?.error;
    throw new Error(message ? String(message) : await fnErrorMessage(error, 'Unknown error'));
  }
  return data;
}

export const supabaseBackend: Backend = {
  isConfigured: isSupabaseConfigured,
  authRedirectError: oauthError,

  auth: {
    async getUser() {
      const { data } = await supabase.auth.getSession();
      return toAppUser(data.session?.user);
    },
    onUserChange(callback) {
      const { data } = supabase.auth.onAuthStateChange((_event, session) => callback(toAppUser(session?.user)));
      return () => data.subscription.unsubscribe();
    },
    async signInWithMicrosoft(redirectTo) {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'azure',
        options: {
          // Supabase Auth requires Azure to return an email; GoTrue adds `openid`
          // itself. No `offline_access` — we never call Microsoft Graph.
          scopes: 'email',
          // Must be allow-listed in Supabase → Authentication → URL Configuration.
          redirectTo,
        },
      });
      return { error: error?.message ?? null };
    },
    async signOut() {
      await supabase.auth.signOut();
    },
  },

  async getMyRole() {
    const { id } = await me();
    const { data, error } = await supabase.from('profiles').select('role').eq('id', id).single();
    if (error) throw new Error(error.message);
    return (data?.role as UserRole | undefined) ?? null;
  },

  async listWorkspaces() {
    const { data, error } = await supabase
      .from('workspaces')
      .select(META_COLS)
      .order('updated_at', { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []) as WorkspaceMeta[];
  },

  async getWorkspace(id) {
    const { data, error } = await supabase.from('workspaces').select('*').eq('id', id).single();
    if (error || !data) throw new Error(error?.message ?? 'Workspace not found');
    return data as WorkspaceRow;
  },

  async createWorkspace(name, data, schemaVersion) {
    const { id } = await me();
    const { data: row, error } = await supabase
      .from('workspaces')
      .insert({ name, data, schema_version: schemaVersion, version: 1, created_by: id, updated_by: id })
      .select(META_COLS)
      .single();
    if (error) throw new Error(error.message);
    return row as WorkspaceMeta;
  },

  async renameWorkspace(id, name) {
    const caller = await me();
    const { error } = await supabase.from('workspaces').update({ name, updated_by: caller.id }).eq('id', id);
    if (error) throw new Error(error.message);
  },

  async deleteWorkspace(id) {
    const { error } = await supabase.from('workspaces').delete().eq('id', id);
    if (error) throw new Error(error.message);
  },

  async saveWorkspace(id, expectedVersion, data, schemaVersion) {
    const caller = await me();
    const { data: rows, error } = await supabase
      .from('workspaces')
      .update({ data, schema_version: schemaVersion, version: expectedVersion + 1, updated_by: caller.id })
      .eq('id', id)
      .eq('version', expectedVersion)
      .eq('locked_by', caller.id)
      .select('version');
    if (error) throw new Error(error.message);
    if (rows && rows.length > 0) return { outcome: 'saved', version: rows[0].version as number };
    const { data: lock, error: lockError } = await supabase
      .from('workspaces')
      .select('locked_by')
      .eq('id', id)
      .maybeSingle();
    if (lockError) throw new Error(lockError.message);
    return lock?.locked_by === caller.id ? { outcome: 'conflict' } : { outcome: 'not_editor' };
  },

  async getWorkspaceVersion(id) {
    const { data, error } = await supabase.from('workspaces').select('version').eq('id', id).single();
    if (error || !data) throw new Error(error?.message ?? 'Workspace not found');
    return data.version as number;
  },

  async getLockState(id) {
    const { data, error } = await supabase
      .from('workspaces')
      .select('locked_by, locked_by_email, locked_at, force_takeover_by')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as LockState | null) ?? null;
  },

  async claimLock(id, staleAfterMs) {
    const caller = await me();
    const staleBefore = new Date(Date.now() - staleAfterMs).toISOString();
    const { data, error } = await supabase
      .from('workspaces')
      .update({ ...CLEARED_LOCK, locked_by: caller.id, locked_by_email: caller.email, locked_at: new Date().toISOString() })
      .eq('id', id)
      .or(`locked_by.is.null,locked_by.eq.${caller.id},locked_at.lt.${staleBefore}`)
      .select('locked_by')
      .maybeSingle();
    if (error) throw new Error(error.message);
    const won = (data as { locked_by: string | null } | null)?.locked_by === caller.id;
    if (won) {
      await supabase.from('workspaces').update(CLEARED_LOCK).eq('locked_by', caller.id).neq('id', id);
    }
    return won;
  },

  async releaseLock(id) {
    const caller = await me();
    const { error } = await supabase.from('workspaces').update(CLEARED_LOCK).eq('id', id).eq('locked_by', caller.id);
    if (error) throw new Error(error.message);
  },

  async heartbeatLock(id) {
    const caller = await me();
    const { error } = await supabase
      .from('workspaces')
      .update({ locked_at: new Date().toISOString() })
      .eq('id', id)
      .eq('locked_by', caller.id);
    if (error) throw new Error(error.message);
  },

  async requestForceTakeover(id) {
    const { error } = await supabase.rpc('request_force_takeover', { p_workspace: id });
    if (error) throw new Error(error.message);
  },

  async forceClaimLock(id) {
    const caller = await me();
    const { error } = await supabase
      .from('workspaces')
      .update({ ...CLEARED_LOCK, locked_by: caller.id, locked_by_email: caller.email, locked_at: new Date().toISOString() })
      .eq('id', id);
    if (error) throw new Error(error.message);
  },

  async listProfiles() {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, email, role, created_at')
      .order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    return (data ?? []) as ProfileRow[];
  },

  async setUserRole(userId, role) {
    await invoke('set-role', { userId, role });
  },

  async removeUser(userId) {
    await invoke('remove-user', { userId });
  },

  // Client preview links. `anon` has no table access to either share table
  // (see the "Client preview links" section of supabase/schema.sql); the
  // signed-out calls go through the token-checked RPCs.
  async createShare(workspaceId, showOptionalModifiers) {
    const { data, error } = await supabase.rpc('create_workspace_share', {
      p_workspace: workspaceId, p_show_optional: showOptionalModifiers,
    });
    if (error) throw new Error(error.message);
    const { id, token, workspace_id, workspace_name, created_at, expires_at, revoked_at, show_optional_modifiers } = data as ShareRow;
    return { id, token, workspace_id, workspace_name, created_at, expires_at, revoked_at, show_optional_modifiers };
  },

  async listShares(workspaceId) {
    const { data, error } = await supabase
      .from('workspace_shares')
      .select(SHARE_COLS)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []) as ShareRow[];
  },

  async revokeShare(shareId) {
    const { error } = await supabase.rpc('revoke_workspace_share', { p_share: shareId });
    if (error) throw new Error(error.message);
  },

  async getSharedSnapshot(token) {
    const { data, error } = await supabase.rpc('get_workspace_share', { p_token: token });
    if (error) throw new Error(error.message);
    return (data as SharedSnapshotRow[] | null)?.[0] ?? null;
  },

  async addShareFeedback(token, f) {
    const { error } = await supabase.rpc('add_share_feedback', {
      p_token: token,
      p_item_id: f.itemId,
      p_item_name: f.itemName,
      p_menu_name: f.menuName,
      p_client_name: f.clientName,
      p_note: f.note,
      p_target_kind: f.targetKind ?? null,
      p_target_ids: f.targetIds ?? null,
      p_target_labels: f.targetLabels ?? null,
      p_context: f.context ?? null,
      p_image_keys: f.imageKeys ?? null,
      p_source: f.source ?? null,
    });
    if (error) throw new Error(error.message);
  },

  // The path comes from the database (checked token, per-link cap); the bucket's
  // insert policy accepts only such a path, and only once.
  async uploadShareFeedbackImage(token, file, contentType) {
    const ext = FEEDBACK_IMAGE_EXT[contentType];
    if (!ext) throw new Error('Only JPEG, PNG or WebP images are allowed.');
    const { data: key, error } = await supabase.rpc('add_share_feedback_image', { p_token: token, p_ext: ext });
    if (error) throw new Error(error.message);
    const { error: uploadError } = await supabase.storage
      .from(FEEDBACK_IMAGE_BUCKET)
      .upload(key as string, file, { contentType, upsert: false });
    if (uploadError) throw new Error(uploadError.message);
    return { key: key as string, url: feedbackImageUrl(key as string) };
  },

  async listShareFeedback(workspaceId) {
    const { data, error } = await supabase
      .from('share_feedback')
      .select(FEEDBACK_COLS)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return ((data ?? []) as unknown as Omit<ShareFeedbackRow, 'image_urls'>[]).map((r) => ({
      ...r,
      image_urls: r.image_keys.map(feedbackImageUrl),
    }));
  },

  async setShareFeedbackResolved(id, resolved) {
    const resolvedBy = resolved ? (await me()).id : null;
    const { error } = await supabase
      .from('share_feedback')
      .update({ resolved_at: resolved ? new Date().toISOString() : null, resolved_by: resolvedBy })
      .eq('id', id);
    if (error) throw new Error(error.message);
  },

  async getSignedUploadUrl(request) {
    const { data, error } = await supabase.functions.invoke('get-signed-upload-url', { body: request });
    if (error) throw new Error(error.message || 'Could not prepare the image upload.');
    return data;
  },
};
