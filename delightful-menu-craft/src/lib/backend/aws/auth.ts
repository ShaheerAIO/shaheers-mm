// Browser side of sign-in for the AWS build: Microsoft Entra ID through the
// Cognito Hosted UI (authorization code + PKCE, no client secret). The server
// accepts the Cognito *ID* token as `Authorization: Bearer …`. Mirrors
// aioinventory/js/auth.js.
//
// No module-level side effects: this file is only ever loaded by awsBackend.

export interface AwsConfig {
  appEnv: string;
  authMode: 'cognito' | 'dev' | 'off';
  cognito: { domain: string; clientId: string; idpName: string } | null;
}

export interface Tokens {
  idToken: string;
  refreshToken?: string;
  /** ID-token expiry, ms since epoch. */
  exp: number;
  /** Local `AUTH_MODE=dev` token: never expires, never refreshed. */
  dev?: boolean;
}

const TOKENS_KEY = 'mm.aws.auth';
const PKCE_KEY = 'mm.aws.pkce';
const DEV_EMAIL_KEY = 'mm.aws.devEmail';
/** Refresh when the ID token has less than this left. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export const SIGN_IN_OFF = 'Sign-in is not set up on this server yet.';

// --- encoding / PKCE ---------------------------------------------------------
export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 32 random bytes, base64url — used for both the PKCE verifier and `state`. */
export const randomString = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

/** RFC 7636 S256: base64url(SHA-256(verifier)). */
export async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
}

export function jwtClaims(jwt: string): Record<string, unknown> {
  try {
    const part = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), '='));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch {
    return {};
  }
}

// --- config ------------------------------------------------------------------
let configPromise: Promise<AwsConfig> | null = null;

/** GET /api/config, once per page load (a failure is retried on the next call). */
export function getConfig(): Promise<AwsConfig> {
  configPromise ??= fetch('/api/config')
    .then(async (res) => {
      if (!res.ok) throw new Error();
      return (await res.json()) as AwsConfig;
    })
    .catch(() => {
      configPromise = null;
      throw new Error('Could not load sign-in settings from the server. Please try again.');
    });
  return configPromise;
}

// --- token storage -----------------------------------------------------------
export function readTokens(): Tokens | null {
  try {
    return JSON.parse(localStorage.getItem(TOKENS_KEY) ?? 'null');
  } catch {
    return null;
  }
}

export function saveTokens(t: Tokens): void {
  localStorage.setItem(TOKENS_KEY, JSON.stringify(t));
}

export function clearTokens(): void {
  localStorage.removeItem(TOKENS_KEY);
}

/** Thrown when Cognito definitively refuses (bad code / revoked refresh token). */
export class TokenRejected extends Error {}

interface TokenResponse {
  id_token: string;
  refresh_token?: string;
  expires_in?: number;
}

async function tokenRequest(cfg: AwsConfig, params: Record<string, string>): Promise<TokenResponse> {
  if (!cfg.cognito) throw new Error(SIGN_IN_OFF);
  const res = await fetch(`https://${cfg.cognito.domain}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.cognito.clientId, ...params }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = body.error_description || body.error || `Sign-in failed (${res.status}).`;
    // 4xx = Cognito said no (invalid_grant etc.); 5xx = try again later.
    throw res.status < 500 ? new TokenRejected(message) : new Error(message);
  }
  return body as TokenResponse;
}

function toTokens(r: TokenResponse, previousRefresh?: string): Tokens {
  const exp = Number(jwtClaims(r.id_token).exp) * 1000 || Date.now() + (r.expires_in ?? 3600) * 1000;
  return { idToken: r.id_token, refreshToken: r.refresh_token ?? previousRefresh, exp };
}

// --- refresh -----------------------------------------------------------------
let refreshing: Promise<string | null> | null = null;
let onSignedOut: () => void = () => {};

/** awsBackend registers this so a failed refresh signs the user out everywhere. */
export function setSignedOutHandler(fn: () => void): void {
  onSignedOut = fn;
}

/** Forget the session locally and tell the app the user is signed out. */
export function dropSession(): void {
  clearTokens();
  onSignedOut();
}

/**
 * Swap the refresh token for a new ID token (single-flight). Cognito refusing
 * it signs the user out and resolves null; a network or 5xx failure throws and
 * keeps the tokens, so a laptop waking up offline isn't signed out.
 */
export function refreshTokens(): Promise<string | null> {
  refreshing ??= (async () => {
    const t = readTokens();
    if (!t) return null;
    if (t.dev || !t.refreshToken) {
      dropSession();
      return null;
    }
    try {
      const r = await tokenRequest(await getConfig(), { grant_type: 'refresh_token', refresh_token: t.refreshToken });
      const next = toTokens(r, t.refreshToken);
      saveTokens(next);
      return next.idToken;
    } catch (e) {
      if (e instanceof TokenRejected) {
        dropSession();
        return null;
      }
      throw new Error('Could not reach the sign-in service. Check your connection and try again.');
    }
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** A current ID token, refreshed when under five minutes remain; null when signed out. */
export async function getIdToken(): Promise<string | null> {
  const t = readTokens();
  if (!t) return null;
  if (t.dev || t.exp - Date.now() > REFRESH_MARGIN_MS) return t.idToken;
  return refreshTokens();
}

// --- redirect ----------------------------------------------------------------
interface PkceRecord {
  verifier: string;
  state: string;
  redirectUri: string;
}

export type RedirectResult =
  | { kind: 'none' }
  | { kind: 'error'; message: string }
  | { kind: 'code'; code: string; verifier: string; redirectUri: string };

/**
 * Read (and consume) what Cognito put on the URL when it sent the browser back.
 * Pure apart from clearing the one-shot PKCE record from `storage`.
 */
export function readRedirect(search: string, storage: Storage = sessionStorage): RedirectResult {
  const q = new URLSearchParams(search);
  if (!q.has('code') && !q.has('error') && !q.has('error_description')) return { kind: 'none' };
  let saved: PkceRecord | null = null;
  try {
    saved = JSON.parse(storage.getItem(PKCE_KEY) ?? 'null');
  } catch {
    /* treated as missing */
  }
  storage.removeItem(PKCE_KEY);
  const error = q.get('error_description') ?? q.get('error');
  if (error) return { kind: 'error', message: error };
  if (!saved || !q.get('state') || saved.state !== q.get('state')) {
    return { kind: 'error', message: 'Sign-in did not match this browser tab. Please try again.' };
  }
  return { kind: 'code', code: q.get('code')!, verifier: saved.verifier, redirectUri: saved.redirectUri };
}

/** Builds the Hosted UI authorize URL and stores the verifier/state for the way back. */
export async function startCognitoSignIn(
  cfg: AwsConfig,
  redirectUri: string,
  storage: Storage = sessionStorage,
): Promise<string> {
  if (!cfg.cognito) throw new Error(SIGN_IN_OFF);
  if (!crypto?.subtle) throw new Error('Sign-in needs a secure (https) connection.');
  const verifier = randomString();
  const state = randomString();
  const challenge = await pkceChallenge(verifier);
  storage.setItem(PKCE_KEY, JSON.stringify({ verifier, state, redirectUri } satisfies PkceRecord));
  const p = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.cognito.clientId,
    redirect_uri: redirectUri,
    identity_provider: cfg.cognito.idpName,
    scope: 'openid email profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `https://${cfg.cognito.domain}/oauth2/authorize?${p}`;
}

export async function exchangeCode(cfg: AwsConfig, code: string, verifier: string, redirectUri: string) {
  const r = await tokenRequest(cfg, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  saveTokens(toTokens(r));
}

/** AUTH_MODE=dev (local only): any email, no password; the server refuses it in production. */
export function devSignIn(): boolean {
  const email = window.prompt(
    'Local sign-in: any email (no password; only works on a dev server).',
    localStorage.getItem(DEV_EMAIL_KEY) ?? '',
  );
  if (!email) return false;
  localStorage.setItem(DEV_EMAIL_KEY, email);
  const payload = new TextEncoder().encode(JSON.stringify({ email, name: email.split('@')[0] }));
  saveTokens({ idToken: `dev:${b64url(payload)}`, exp: Number.MAX_SAFE_INTEGER, dev: true });
  return true;
}

export function logoutUrl(cfg: AwsConfig, origin: string): string | null {
  if (cfg.authMode !== 'cognito' || !cfg.cognito) return null;
  const p = new URLSearchParams({ client_id: cfg.cognito.clientId, logout_uri: `${origin}/login` });
  return `https://${cfg.cognito.domain}/logout?${p}`;
}
