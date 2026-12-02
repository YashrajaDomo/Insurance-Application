import { describe, expect, it } from 'vitest';

const baseUrl = process.env.E2E_BASE_URL;
const stack = describe.skipIf(!baseUrl);

stack('running application E2E smoke', () => {
  const url = (path: string) => new URL(path, baseUrl ?? 'http://127.0.0.1:3000').toString();

  it('[AC-UI-01] serves the SPA and its accessible root document', async () => {
    const response = await fetch(url('/'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    const html = await response.text();
    expect(html).toContain('Northstar Insurance');
    expect(html).toContain('/assets/');

    const health = await fetch(url('/healthz'));
    expect(health.status).toBe(200);
    expect(await health.text()).toContain('ok');
  });

  it('[AC-AUTHZ-01][AC-UI-02] keeps protected API routes private and starts OIDC sign-in', async () => {
    const session = await fetch(url('/auth/session'));
    expect(session.status).toBe(200);
    expect(await session.json()).toMatchObject({ authenticated: false });

    const protectedResponse = await fetch(url('/api/v1/me'));
    expect(protectedResponse.status).toBe(401);
    expect(protectedResponse.headers.get('content-type')).toContain('application/problem+json');

    const login = await fetch(url('/auth/login?returnTo=%2Fapp%2Foverview'), { redirect: 'manual' });
    expect(login.status).toBe(302);
    // The redirect may be relative or absolute, but must stay on the app's own origin.
    const location = new URL(login.headers.get('location') ?? '', url('/'));
    expect(location.origin).toBe(new URL(url('/')).origin);
    expect(location.pathname).toBe('/oauth/authorize');
  });
});
