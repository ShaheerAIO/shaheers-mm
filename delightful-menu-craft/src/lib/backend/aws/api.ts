import { dropSession, getIdToken, readTokens, refreshTokens } from './auth';

// Same-origin calls to the Menu Manager API. Errors come back as `{ error }`;
// they surface as `new Error(error)` so callers can show them as-is.

interface RequestOptions {
  body?: unknown;
  /** Sent as-is with this Content-Type instead of a JSON body (file uploads). */
  raw?: { data: Blob; type: string };
  /** For calls made from `pagehide`, which the browser would otherwise cancel. */
  keepalive?: boolean;
}

/** Thrown for a non-2xx answer; `status` lets callers treat e.g. 404 specially. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
  }
}

function send(method: string, path: string, opts: RequestOptions, token: string | null): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.raw) headers['Content-Type'] = opts.raw.type;
  else if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`/api${path}`, {
    method,
    headers,
    body: opts.raw ? opts.raw.data : opts.body === undefined ? undefined : JSON.stringify(opts.body),
    keepalive: opts.keepalive,
  });
}

async function parse(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function result<T>(res: Response): Promise<T> {
  const body = await parse(res);
  if (!res.ok) {
    const message = (body as { error?: unknown } | undefined)?.error;
    throw new ApiError(message ? String(message) : `Server error (${res.status}).`, res.status, body);
  }
  return body as T;
}

/** Signed-in request. A 401 refreshes the token once and retries. */
export async function authedResponse(method: string, path: string, opts: RequestOptions = {}): Promise<Response> {
  const token = await getIdToken();
  if (!token) throw new ApiError('Not signed in.', 401, undefined);
  const res = await send(method, path, opts, token);
  if (res.status !== 401) return res;
  // Another call may already have refreshed; only hit Cognito if not.
  const stored = readTokens()?.idToken;
  const fresh = stored && stored !== token ? stored : await refreshTokens();
  if (!fresh) return res; // refresh refused: already signed out
  const retried = await send(method, path, opts, fresh);
  // The server refuses even a fresh token: the session is no good.
  if (retried.status === 401) dropSession();
  return retried;
}

export async function api<T = void>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  return result<T>(await authedResponse(method, path, opts));
}

/** No Authorization header, no session lookup: works signed out (client preview links). */
export async function publicApi<T = void>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  return result<T>(await send(method, path, opts, null));
}
