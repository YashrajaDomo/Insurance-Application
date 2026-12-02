// Test helpers: a fetch mock that answers by URL, and a JSON response builder.
import { vi } from 'vitest';

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

export const emptyPage = { data: [], page: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0 } };

export function session(role: 'client' | 'agent' | 'admin') {
  return {
    authenticated: true,
    csrfToken: 'csrf-123',
    user: { id: `${role}-1`, role, email: `${role}@insure.local`, name: `Test ${role}` },
  };
}

/** Replaces global fetch. `answer` gets the URL and init and returns a Response. */
export function mockFetch(answer: (url: string, init: RequestInit) => Response) {
  const fn = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) =>
    Promise.resolve(answer(String(input), init)),
  );
  vi.stubGlobal('fetch', fn);
  return fn;
}

/** Header value from a recorded fetch call. */
export function header(init: RequestInit | undefined, name: string): string | undefined {
  return (init?.headers as Record<string, string> | undefined)?.[name];
}
