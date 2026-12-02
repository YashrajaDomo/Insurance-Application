// The one fetch wrapper: cookies, CSRF header, idempotency keys, problem+json errors, 401 -> login.

export interface FieldError {
  path: string;
  message: string;
}

/** An error response from the gateway or a service (problem+json). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly correlationId?: string,
    readonly errors: FieldError[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let csrfToken = '';

/** Called once the session is loaded; every non-GET request then carries the token. */
export function setCsrfToken(token: string): void {
  csrfToken = token;
}

/** Page navigation lives on an object so tests can replace it. */
export const browser = {
  go(url: string): void {
    window.location.assign(url);
  },
};

export function loginUrl(returnTo = window.location.pathname + window.location.search): string {
  const safe = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/';
  return `/auth/login?returnTo=${encodeURIComponent(safe)}`;
}

/** A fresh key for one payment / creation attempt (matches ^[A-Za-z0-9_-]{16,128}$). */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export interface ApiOptions {
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { accept: 'application/json' };
  let body: BodyInit | undefined;
  if (options.body instanceof FormData) {
    body = options.body; // the browser sets the multipart content-type
  } else if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  if (method !== 'GET' && csrfToken) headers['x-csrf-token'] = csrfToken;
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;

  const response = await fetch(path, { method, headers, body, credentials: 'include' });

  if (response.status === 401 && path.startsWith('/api/')) {
    browser.go(loginUrl());
  }
  if (!response.ok) {
    const problem = (await response.json().catch(() => ({}))) as Partial<{
      detail: string;
      title: string;
      code: string;
      correlationId: string;
      errors: FieldError[];
    }>;
    throw new ApiError(
      problem.detail ?? problem.title ?? `Request failed (${response.status})`,
      response.status,
      problem.code,
      problem.correlationId ?? response.headers.get('x-correlation-id') ?? undefined,
      problem.errors ?? [],
    );
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Field errors keyed by path (e.g. "inputs.age"), for showing next to form fields. */
export function fieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  return Object.fromEntries(error.errors.map((e) => [e.path, e.message]));
}

/** Builds "?a=1&b=2", skipping empty values. */
export function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}
