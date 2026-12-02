// App shell: grouped admin menu, mobile drawer button, unread bell, and the client dashboard counts.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { emptyPage, json, mockFetch, session } from './helpers';

const count = (totalItems: number) => ({
  data: [],
  page: { page: 1, pageSize: 1, totalItems, totalPages: 1 },
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('app shell', () => {
  it('groups admin pages under "Administration" and marks the current page', async () => {
    mockFetch((url) => (url === '/auth/session' ? json(session('admin')) : json(emptyPage)));
    renderAt('/admin/audit');
    const menu = await screen.findByRole('navigation', { name: 'Main' });
    const group = within(menu).getByRole('group', { name: 'Administration' });
    for (const name of [
      'Review queue',
      'Users',
      'Underwriting',
      'Audit logs',
      'Security events',
      'Templates',
      'Settings',
    ])
      expect(within(group).getByRole('link', { name })).toBeTruthy();
    for (const name of [
      'Dashboard',
      'Clients',
      'Products',
      'Policies',
      'Claims',
      'Payments',
      'Notifications',
    ])
      expect(within(menu).getByRole('link', { name })).toBeTruthy();
    expect(within(group).getByRole('link', { name: 'Audit logs' }).getAttribute('aria-current')).toBe('page');
  });

  it('has a menu button for the mobile drawer and shows the unread count on the bell', async () => {
    mockFetch((url) => {
      if (url === '/auth/session') return json(session('client'));
      if (url.startsWith('/api/v1/notifications?unread=true')) return json(count(3));
      return json(emptyPage);
    });
    renderAt('/policies');
    const toggle = await screen.findByRole('button', { name: 'Open menu' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(await screen.findByRole('link', { name: 'Notifications, 3 unread' })).toBeTruthy();
  });

  it('shows a client their counts and quick actions on the dashboard', async () => {
    mockFetch((url) => {
      if (url === '/auth/session') return json(session('client'));
      if (url.startsWith('/api/v1/policies?status=active')) return json(count(2));
      if (url.startsWith('/api/v1/quotes?status=quoted')) return json(count(1));
      return json(emptyPage);
    });
    renderAt('/dashboard');
    expect(await screen.findByRole('heading', { name: 'Welcome back, Test' })).toBeTruthy();
    const active = await screen.findByRole('link', { name: /Active policies/ });
    await vi.waitFor(() => expect(active.textContent).toContain('2'));
    for (const name of ['Get a quote', 'Make a payment', 'Submit a claim', 'View documents'])
      expect(screen.getByRole('link', { name })).toBeTruthy();
    expect(await screen.findByText("No outstanding invoices. You're all paid up.")).toBeTruthy();
  });
});
