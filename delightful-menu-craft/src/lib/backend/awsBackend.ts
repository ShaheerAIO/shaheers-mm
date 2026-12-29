import { ApiError, api, authedResponse, publicApi } from './aws/api';
import {
  SIGN_IN_OFF,
  clearTokens,
  devSignIn,
  exchangeCode,
  getConfig,
  getIdToken,
  logoutUrl,
  readRedirect,
  type RedirectResult,
  setSignedOutHandler,
  startCognitoSignIn,
} from './aws/auth';
import type {
  AppUser,
  Backend,
  LockState,
  ProfileRow,
  SaveResult,
  ShareFeedbackRow,
  SharedSnapshotRow,
  ShareRow,
  UploadedFeedbackImage,
  UserRole,
  WorkspaceMeta,
  WorkspaceRow,
} from './types';

// Talks to the Menu Manager API on the same origin (server/), which runs every
// rule as a function in aws/db/schema.sql.
//
// A factory, not a module-level object: importing this file must do nothing, so
// a Supabase build (or dev server) that never selects it never reads or strips
// the sign-in redirect on /login, and Rollup drops it whole.

interface Me {
  id: string;
  email: string | null;
  role: UserRole | null;
}

const enc = encodeURIComponent;
const toAppUser = (me: Me): AppUser => ({ id: me.id, email: me.email });

export function createAwsBackend(): Backend {
  const listeners = new Set<(user: AppUser | null) => void>();
  const notify = (user: AppUser | null) => listeners.forEach((fn) => fn(user));

  /** `/api/me` for the current ID token: the APP user id (what locked_by holds), not the Cognito sub. */
  let meCache: { token: string; promise: Promise<Me> } | null = null;

  async function getMe(): Promise<Me | null> {
    const token = await getIdToken();
    if (!token) return null;
    if (meCache?.token !== token) {
      const promise = api<Me>('GET', '/me');
      meCache = { token, promise };
      promise.catch(() => {
        if (meCache?.promise === promise) meCache = null;
      });
    }
    return meCache.promise;
  }

  function forgetSession() {
    clearTokens();
    meCache = null;
  }

  setSignedOutHandler(() => {
    meCache = null;
    notify(null);
  });

  /** Send the failure back through /login?error_description=…, which the Login page shows. */
  function failSignIn(message: string) {
    forgetSession();
    window.location.replace(`/login?${new URLSearchParams({ error_description: message })}`);
  }

  // Back from Cognito at /login?code=…&state=… (or ?error_description=…): read and
  // strip the URL synchronously, before the router renders, so a refresh never
  // replays a used code. The exchange runs once per page load; getUser() waits
  // for it, which keeps AuthContext (and so the Login spinner) loading meanwhile.
  const redirect: RedirectResult =
    window.location.pathname === '/login' ? readRedirect(window.location.search) : { kind: 'none' };
  if (redirect.kind !== 'none') {
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.hash);
  }

  const startup: Promise<void> =
    redirect.kind !== 'code'
      ? Promise.resolve()
      : (async () => {
          try {
            await exchangeCode(await getConfig(), redirect.code, redirect.verifier, redirect.redirectUri);
            // Sign-in isn't done until the app accepts the account (e.g. aioapp.com only).
            const me = await getMe();
            if (me) notify(toAppUser(me));
          } catch (e) {
            failSignIn((e as Error).message || 'Sign-in did not complete. Please try again.');
          }
        })();

  return {
    // Always true: the AWS build has no build-time settings to miss. Server-side
    // problems (unreachable /api/config, AUTH_MODE=off) come back from
    // signInWithMicrosoft as `{ error }`, which the Login page shows.
    isConfigured: true,
    authRedirectError: redirect.kind === 'error' ? redirect.message : null,

    auth: {
      async getUser() {
        await startup;
        try {
          const me = await getMe();
          return me ? toAppUser(me) : null;
        } catch (e) {
          // The account was refused (removed, or not allowed): drop the session.
          if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
            forgetSession();
          } else {
            console.error('[auth] could not load the signed-in user', e);
          }
          return null;
        }
      },

      onUserChange(callback) {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },

      async signInWithMicrosoft(redirectTo) {
        try {
          const cfg = await getConfig();
          if (cfg.authMode === 'off') return { error: SIGN_IN_OFF };
          if (cfg.authMode === 'dev') {
            if (!devSignIn()) return { error: 'Sign-in cancelled.' };
            try {
              const me = await getMe();
              if (me) notify(toAppUser(me));
              return { error: null };
            } catch (e) {
              forgetSession();
              throw e;
            }
          }
          window.location.assign(await startCognitoSignIn(cfg, redirectTo));
          return await new Promise<never>(() => {}); // the page is leaving
        } catch (e) {
          return { error: (e as Error).message };
        }
      },

      async signOut() {
        forgetSession();
        const url = await getConfig().then(
          (cfg) => logoutUrl(cfg, window.location.origin),
          () => null,
        );
        if (url) {
          // Also end the Hosted UI session, or the next sign-in skips Microsoft.
          window.location.assign(url);
          return;
        }
        notify(null);
      },
    },

    async getMyRole() {
      const me = await getMe();
      if (!me) throw new Error('Not signed in.');
      return me.role ?? null;
    },

    listWorkspaces: () => api<WorkspaceMeta[]>('GET', '/workspaces'),
    getWorkspace: (id) => api<WorkspaceRow>('GET', `/workspaces/${enc(id)}`),
    createWorkspace: (name, data, schemaVersion) =>
      api<WorkspaceMeta>('POST', '/workspaces', { body: { name, data, schemaVersion } }),
    renameWorkspace: (id, name) => api('PATCH', `/workspaces/${enc(id)}`, { body: { name } }),
    deleteWorkspace: (id) => api('DELETE', `/workspaces/${enc(id)}`),
    saveWorkspace: (id, expectedVersion, data, schemaVersion) =>
      api<SaveResult>('PUT', `/workspaces/${enc(id)}/data`, { body: { expectedVersion, data, schemaVersion } }),
    async getWorkspaceVersion(id) {
      return (await api<{ version: number }>('GET', `/workspaces/${enc(id)}/version`)).version;
    },

    async getLockState(id) {
      return (await api<LockState | null>('GET', `/workspaces/${enc(id)}/lock`)) ?? null;
    },
    async claimLock(id, staleAfterMs) {
      return (await api<{ won: boolean }>('POST', `/workspaces/${enc(id)}/lock/claim`, { body: { staleAfterMs } })).won;
    },
    // Runs from `pagehide`; keepalive lets the request outlive the page.
    releaseLock: (id) => api('POST', `/workspaces/${enc(id)}/lock/release`, { keepalive: true }),
    heartbeatLock: (id) => api('POST', `/workspaces/${enc(id)}/lock/heartbeat`),
    requestForceTakeover: (id) => api('POST', `/workspaces/${enc(id)}/lock/force-request`),
    forceClaimLock: (id) => api('POST', `/workspaces/${enc(id)}/lock/force-claim`),

    listProfiles: () => api<ProfileRow[]>('GET', '/profiles'),
    setUserRole: (userId, role) => api('PUT', `/profiles/${enc(userId)}/role`, { body: { role } }),
    removeUser: (userId) => api('DELETE', `/profiles/${enc(userId)}`),

    createShare: (workspaceId, showOptionalModifiers) =>
      api<ShareRow>('POST', `/workspaces/${enc(workspaceId)}/shares`, { body: { showOptionalModifiers } }),
    listShares: (workspaceId) => api<ShareRow[]>('GET', `/workspaces/${enc(workspaceId)}/shares`),
    revokeShare: (shareId) => api('POST', `/shares/${enc(shareId)}/revoke`),
    async getSharedSnapshot(token) {
      try {
        return await publicApi<SharedSnapshotRow>('GET', `/share/${enc(token)}`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    addShareFeedback: (token, feedback) => publicApi('POST', `/share/${enc(token)}/feedback`, { body: feedback }),
    uploadShareFeedbackImage: (token, file, contentType) =>
      publicApi<UploadedFeedbackImage>('POST', `/share/${enc(token)}/images`, { raw: { data: file, type: contentType } }),
    listShareFeedback: (workspaceId) => api<ShareFeedbackRow[]>('GET', `/workspaces/${enc(workspaceId)}/feedback`),
    setShareFeedbackResolved: (id, resolved) =>
      api('PUT', `/feedback/${enc(String(id))}/resolved`, { body: { resolved } }),

    async getSignedUploadUrl(request) {
      const res = await authedResponse('POST', '/uploads/sign', { body: request });
      const envelope = (await res.json().catch(() => null)) as { message?: unknown; error?: unknown } | null;
      if (!res.ok) {
        const message = envelope?.message || envelope?.error;
        throw new Error(message ? String(message) : 'Could not prepare the image upload.');
      }
      return envelope;
    },
  };
}
