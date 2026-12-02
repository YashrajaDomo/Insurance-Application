// The fetch wrapper: cookies, CSRF header, 401 -> login, problem+json errors.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, browser, setCsrfToken } from '../src/api';
import { header, json, mockFetch } from './helpers';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCsrfToken('');
});

describe('api()', () => {
  it('[AC-IAM-02] sends the session cookie and the X-CSRF-Token header on POST', async () => {
    const fetch = mockFetch(() => json({ id: 'q1' }, 201));
    setCsrfToken('csrf-123');
    await api('/api/v1/quotes', { method: 'POST', body: { productId: 'p1' } });
    const [, init] = fetch.mock.calls[0]!;
    expect(init?.credentials).toBe('include');
    expect(header(init, 'x-csrf-token')).toBe('csrf-123');
    expect(init?.body).toBe(JSON.stringify({ productId: 'p1' }));
  });

  it('[AC-IAM-02] does not send the CSRF header on GET', async () => {
    const fetch = mockFetch(() => json({ data: [] }));
    setCsrfToken('csrf-123');
    await api('/api/v1/policies');
    const [, init] = fetch.mock.calls[0]!;
    expect(init?.credentials).toBe('include');
    expect(header(init, 'x-csrf-token')).toBeUndefined();
  });

  it('[AC-AUTHZ-01] a 401 from the API sends the browser to login and back to the same page', async () => {
    window.history.pushState({}, '', '/claims?status=submitted');
    const go = vi.spyOn(browser, 'go').mockImplementation(() => {});
    mockFetch(() =>
      json({ code: 'UNAUTHENTICATED', detail: 'Authentication required', correlationId: 'c1' }, 401),
    );
    await expect(api('/api/v1/claims')).rejects.toBeInstanceOf(ApiError);
    expect(go).toHaveBeenCalledWith('/auth/login?returnTo=%2Fclaims%3Fstatus%3Dsubmitted');
  });

  it('[AC-ERR-01] keeps the problem detail, field errors and correlation id', async () => {
    mockFetch(() =>
      json(
        {
          code: 'VALIDATION_FAILED',
          detail: 'Invalid input',
          correlationId: 'corr-9',
          errors: [{ path: 'email', message: 'bad' }],
        },
        400,
      ),
    );
    const error = await api('/api/v1/registrations', { method: 'POST', body: {} }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    const problem = error as ApiError;
    expect(problem.message).toBe('Invalid input');
    expect(problem.status).toBe(400);
    expect(problem.correlationId).toBe('corr-9');
    expect(problem.errors).toEqual([{ path: 'email', message: 'bad' }]);
  });
});
