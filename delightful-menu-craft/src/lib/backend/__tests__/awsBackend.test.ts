import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Backend } from '../types';

// The AWS backend against a mocked fetch: the parts that fail silently if they
// break — PKCE, the state check, refresh-and-retry, public share calls staying
// anonymous, and the pagehide lock release outliving the page.

const CONFIG = {
  appEnv: 'test',
  authMode: 'cognito',
  cognito: { domain: 'auth.example.com', clientId: 'client-1', idpName: 'AIOEntra' },
};
const TOKEN_URL = 'https://auth.example.com/oauth2/token';
const TOKENS_KEY = 'mm.aws.auth';

const b64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (claims: Record<string, unknown>) => `${b64url('{"alg":"none"}')}.${b64url(JSON.stringify(claims))}.sig`;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

type Route = (init: RequestInit | undefined) => Response | Promise<Response>;
let routes: Record<string, Route[]>;
let fetchMock: ReturnType<typeof vi.fn>;

/** Queue responses per "METHOD url"; each call takes the next one. */
function on(method: string, url: string, ...responses: Route[]) {
  (routes[`${method} ${url}`] ??= []).push(...responses);
}

const calls = (method: string, url: string) =>
  fetchMock.mock.calls.filter(([u, init]) => u === url && (init?.method ?? 'GET') === method);
const authHeader = (init: RequestInit | undefined) =>
  (init?.headers as Record<string, string> | undefined)?.Authorization;

function signIn(overrides: Partial<{ idToken: string; refreshToken: string; exp: number }> = {}) {
  localStorage.setItem(
    TOKENS_KEY,
    JSON.stringify({ idToken: 'id-old', refreshToken: 'refresh-1', exp: Date.now() + 3600_000, ...overrides }),
  );
}

async function load(): Promise<Backend> {
  vi.resetModules();
  const { createAwsBackend } = await import('../awsBackend');
  return createAwsBackend();
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  routes = {};
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const next = routes[key]?.shift();
    if (!next) throw new Error(`unexpected fetch: ${key}`);
    return next(init);
  });
  vi.stubGlobal('fetch', fetchMock);
  on('GET', '/api/config', () => json(CONFIG));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PKCE and the redirect state check', () => {
  it('derives the S256 challenge per RFC 7636 (appendix B)', async () => {
    const { pkceChallenge } = await import('../aws/auth');
    expect(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it('builds the authorize URL and round-trips verifier + state through sessionStorage', async () => {
    const { startCognitoSignIn, readRedirect, pkceChallenge } = await import('../aws/auth');
    const url = new URL(await startCognitoSignIn(CONFIG as never, 'https://app.example.com/login'));
    const p = url.searchParams;

    expect(url.origin + url.pathname).toBe('https://auth.example.com/oauth2/authorize');
    expect(Object.fromEntries(p)).toMatchObject({
      response_type: 'code',
      client_id: 'client-1',
      redirect_uri: 'https://app.example.com/login',
      identity_provider: 'AIOEntra',
      scope: 'openid email profile',
      code_challenge_method: 'S256',
    });
    expect(p.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const back = readRedirect(`?code=abc&state=${p.get('state')}`);
    expect(back).toMatchObject({ kind: 'code', code: 'abc', redirectUri: 'https://app.example.com/login' });
    if (back.kind !== 'code') throw new Error('unreachable');
    expect(back.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await pkceChallenge(back.verifier)).toBe(p.get('code_challenge'));

    // One-shot: the record is consumed, so replaying the URL fails.
    expect(readRedirect(`?code=abc&state=${p.get('state')}`).kind).toBe('error');
  });

  it('refuses a code whose state does not match this tab', async () => {
    const { startCognitoSignIn, readRedirect } = await import('../aws/auth');
    await startCognitoSignIn(CONFIG as never, 'https://app.example.com/login');
    expect(readRedirect('?code=abc&state=forged')).toEqual({
      kind: 'error',
      message: 'Sign-in did not match this browser tab. Please try again.',
    });
    expect(readRedirect('?code=abc').kind).toBe('error'); // no record at all
  });

  it("passes the identity provider's error through", async () => {
    const { readRedirect } = await import('../aws/auth');
    expect(readRedirect('?error=access_denied&error_description=Only+aioapp.com+accounts')).toEqual({
      kind: 'error',
      message: 'Only aioapp.com accounts',
    });
    expect(readRedirect('?foo=1')).toEqual({ kind: 'none' });
  });
});

describe('token refresh', () => {
  it('on a 401, refreshes once with the refresh token and retries with the new ID token', async () => {
    signIn();
    const fresh = jwt({ exp: Math.floor(Date.now() / 1000) + 3600 });
    on(
      'GET',
      '/api/workspaces',
      () => json({ error: 'expired' }, 401),
      () => json([]),
    );
    on('POST', TOKEN_URL, () => json({ id_token: fresh, expires_in: 3600 }));
    const backend = await load();

    await expect(backend.listWorkspaces()).resolves.toEqual([]);

    const api = calls('GET', '/api/workspaces');
    expect(api.map(([, init]) => authHeader(init))).toEqual(['Bearer id-old', `Bearer ${fresh}`]);
    const [[, tokenInit]] = calls('POST', TOKEN_URL);
    expect(Object.fromEntries(new URLSearchParams(String(tokenInit.body)))).toEqual({
      client_id: 'client-1',
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
    });
    // Cognito doesn't send a new refresh token; the old one is kept.
    expect(JSON.parse(localStorage.getItem(TOKENS_KEY)!)).toMatchObject({ idToken: fresh, refreshToken: 'refresh-1' });
  });

  it('refreshes before calling the API when the ID token is about to expire', async () => {
    signIn({ exp: Date.now() + 60_000 });
    const fresh = jwt({ exp: Math.floor(Date.now() / 1000) + 3600 });
    on('POST', TOKEN_URL, () => json({ id_token: fresh }));
    on('GET', '/api/workspaces', () => json([]));
    const backend = await load();

    await backend.listWorkspaces();
    expect(authHeader(calls('GET', '/api/workspaces')[0][1])).toBe(`Bearer ${fresh}`);
  });

  it('signs out when Cognito refuses the refresh token', async () => {
    signIn();
    on('GET', '/api/workspaces', () => json({ error: 'expired' }, 401));
    on('POST', TOKEN_URL, () => json({ error: 'invalid_grant' }, 400));
    const backend = await load();
    const seen: unknown[] = [];
    backend.auth.onUserChange((u) => seen.push(u));

    await expect(backend.listWorkspaces()).rejects.toThrow('expired');
    expect(localStorage.getItem(TOKENS_KEY)).toBeNull();
    expect(seen).toEqual([null]);
    expect(calls('GET', '/api/workspaces')).toHaveLength(1); // no retry without a token
  });

  it('keeps the session when the refresh fails for a network reason', async () => {
    signIn({ exp: Date.now() + 60_000 });
    on('POST', TOKEN_URL, () => Promise.reject(new TypeError('Failed to fetch')));
    const backend = await load();

    await expect(backend.listWorkspaces()).rejects.toThrow(/Could not reach the sign-in service/);
    expect(localStorage.getItem(TOKENS_KEY)).not.toBeNull();
  });
});

describe('back from Cognito at /login', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));

  it('exchanges the code, strips it from the URL and reports the app user', async () => {
    const { startCognitoSignIn } = await import('../aws/auth');
    const state = new URL(
      await startCognitoSignIn(CONFIG as never, `${window.location.origin}/login`),
    ).searchParams.get('state');
    window.history.replaceState(null, '', `/login?code=c-1&state=${state}`);
    const idToken = jwt({ exp: Math.floor(Date.now() / 1000) + 3600 });
    on('POST', TOKEN_URL, () => json({ id_token: idToken, refresh_token: 'r-1' }));
    on('GET', '/api/me', () => json({ id: 'app-user-1', email: 'a@aioapp.com', role: 'member' }));

    const backend = await load();
    expect(window.location.search).toBe(''); // stripped before the router renders
    expect(backend.authRedirectError).toBeNull();
    const seen: unknown[] = [];
    backend.auth.onUserChange((u) => seen.push(u));

    expect(await backend.auth.getUser()).toEqual({ id: 'app-user-1', email: 'a@aioapp.com' });
    expect(seen).toEqual([{ id: 'app-user-1', email: 'a@aioapp.com' }]);
    const [[, tokenInit]] = calls('POST', TOKEN_URL);
    const form = Object.fromEntries(new URLSearchParams(String(tokenInit.body)));
    expect(form).toMatchObject({
      grant_type: 'authorization_code',
      code: 'c-1',
      redirect_uri: `${window.location.origin}/login`,
    });
    expect(form.code_verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(authHeader(calls('GET', '/api/me')[0][1])).toBe(`Bearer ${idToken}`);
  });

  it('turns a provider error into authRedirectError without calling anything', async () => {
    window.history.replaceState(null, '', '/login?error=access_denied&error_description=Nope');
    const backend = await load();
    expect(backend.authRedirectError).toBe('Nope');
    expect(window.location.search).toBe('');
    expect(await backend.auth.getUser()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('getUser', () => {
  it('returns the app user id from /api/me, cached per token', async () => {
    signIn();
    on('GET', '/api/me', () => json({ id: 'app-user-1', email: 'a@aioapp.com', role: 'admin' }));
    const backend = await load();

    expect(await backend.auth.getUser()).toEqual({ id: 'app-user-1', email: 'a@aioapp.com' });
    expect(await backend.getMyRole()).toBe('admin');
    expect(calls('GET', '/api/me')).toHaveLength(1);
  });

  it('is null and makes no request when signed out', async () => {
    const backend = await load();
    expect(await backend.auth.getUser()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('client preview links (no sign-in)', () => {
  it('never sends Authorization, even with a session in storage', async () => {
    signIn();
    const snapshot = { workspace_name: 'W', snapshot: {}, schema_version: 8, expires_at: 'x' };
    on('GET', '/api/share/tok%2F1', () => json(snapshot));
    on('POST', '/api/share/tok%2F1/feedback', () => new Response(null, { status: 204 }));
    const backend = await load();

    expect(await backend.getSharedSnapshot('tok/1')).toEqual(snapshot);
    await backend.addShareFeedback('tok/1', {
      itemId: 7,
      itemName: 'Fries',
      menuName: 'Main Menu',
      clientName: null,
      note: 'Too salty',
    });

    for (const [, init] of fetchMock.mock.calls) expect(authHeader(init)).toBeUndefined();
    const [[, post]] = calls('POST', '/api/share/tok%2F1/feedback');
    expect(JSON.parse(String(post.body))).toEqual({
      itemId: 7,
      itemName: 'Fries',
      menuName: 'Main Menu',
      clientName: null,
      note: 'Too salty',
    });
    // No token lookup, so no refresh and no /api/config either.
    expect(calls('GET', '/api/config')).toHaveLength(0);
  });

  it('uploads a feedback image as the raw body and sends targets and image keys', async () => {
    signIn();
    const uploaded = { key: 'ops-menu-manager/feedback/s/abc.png', url: 'https://cdn/x.png' };
    on('POST', '/api/share/tok/images', () => json(uploaded, 201));
    on('POST', '/api/share/tok/feedback', () => new Response(null, { status: 204 }));
    const backend = await load();
    const file = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])]);

    expect(await backend.uploadShareFeedbackImage('tok', file, 'image/png')).toEqual(uploaded);
    const [[, up]] = calls('POST', '/api/share/tok/images');
    expect(up.body).toBe(file);
    expect((up.headers as Record<string, string>)['Content-Type']).toBe('image/png');

    const note = {
      itemId: null,
      itemName: null,
      menuName: 'Lunch',
      clientName: null,
      note: 'Raise $1',
      targetKind: 'item' as const,
      targetIds: [1, 2],
      targetLabels: ['A', 'B'],
      context: 'A: Burgers',
      imageKeys: [uploaded.key],
    };
    await backend.addShareFeedback('tok', note);
    const [[, post]] = calls('POST', '/api/share/tok/feedback');
    expect(JSON.parse(String(post.body))).toEqual(note);
    for (const [, init] of fetchMock.mock.calls) expect(authHeader(init)).toBeUndefined();
  });

  it('returns null for an unknown, revoked or expired token', async () => {
    on('GET', '/api/share/gone', () => json({ error: 'Not found' }, 404));
    const backend = await load();
    expect(await backend.getSharedSnapshot('gone')).toBeNull();
  });
});

describe('locks', () => {
  it('releases with keepalive so the request survives pagehide', async () => {
    signIn();
    on('POST', '/api/workspaces/w1/lock/release', () => new Response(null, { status: 204 }));
    const backend = await load();

    await backend.releaseLock('w1');
    const [[, init]] = calls('POST', '/api/workspaces/w1/lock/release');
    expect(init.keepalive).toBe(true);
    expect(authHeader(init)).toBe('Bearer id-old');
  });

  it("surfaces the server's error message", async () => {
    signIn();
    on('POST', '/api/workspaces/w1/lock/force-claim', () => json({ error: 'Only admins can take over.' }, 403));
    const backend = await load();
    await expect(backend.forceClaimLock('w1')).rejects.toThrow('Only admins can take over.');
  });
});
