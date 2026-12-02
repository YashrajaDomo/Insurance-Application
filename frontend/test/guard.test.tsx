// Route guard: each route is limited to roles; the wrong role sees permission denied.
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { emptyPage, json, mockFetch, session } from './helpers';

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('route guard', () => {
  it('[AC-UI-02] a client opening an admin page sees permission denied and no admin data is requested', async () => {
    const fetch = mockFetch((url) => (url === '/auth/session' ? json(session('client')) : json(emptyPage)));
    renderAt('/admin/users');
    expect(await screen.findByText('Permission denied')).toBeTruthy();
    expect(fetch.mock.calls.some(([url]) => String(url).startsWith('/api/v1/users'))).toBe(false);
  });

  it('[AC-UI-02] an agent opening the client-only profile page sees permission denied', async () => {
    mockFetch((url) => (url === '/auth/session' ? json(session('agent')) : json(emptyPage)));
    renderAt('/profile');
    expect(await screen.findByText('Permission denied')).toBeTruthy();
  });

  it('[AC-UI-02] an admin can open the users page', async () => {
    mockFetch((url) => (url === '/auth/session' ? json(session('admin')) : json(emptyPage)));
    renderAt('/admin/users');
    expect(await screen.findByRole('heading', { name: 'Users' })).toBeTruthy();
    expect(await screen.findByText('No users match.')).toBeTruthy();
    expect(screen.queryByText('Permission denied')).toBeNull();
  });

  it('[AC-UI-02] the menu only shows pages the role may open', async () => {
    mockFetch((url) => (url === '/auth/session' ? json(session('client')) : json(emptyPage)));
    renderAt('/dashboard');
    const menu = await screen.findByRole('navigation', { name: 'Main' });
    expect(menu.textContent).toContain('Billing');
    expect(menu.textContent).not.toContain('Users');
    expect(menu.textContent).not.toContain('Audit logs');
  });

  it('[AC-UI-02] a signed-out visitor on a protected page is offered sign-in', async () => {
    mockFetch(() => json({ authenticated: false }));
    renderAt('/claims');
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
  });
});
