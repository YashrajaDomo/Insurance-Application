// App shell: loads the session, shows the role's sidebar and top bar, and guards every route by role (AC-UI-02).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation } from 'react-router';
import { api, browser, setCsrfToken } from './api';
import { UserContext, useApi } from './hooks';
import type { Page, Role, User } from './types';
import { Button } from './ui/Button';
import { Icon, type IconName } from './ui/Icon';
import { ErrorNote, Forbidden, LoadingState, NotFound } from './ui/PageState';
import { ToastProvider } from './ui/Toast';
import { Landing, Register } from './pages/Public';
import { Dashboard } from './pages/Dashboard';
import { Profile } from './pages/Profile';
import { ProductDetail, ProductNew, Products } from './pages/Products';
import { QuoteCompare, QuoteDetail, QuoteNew, Quotes } from './pages/Quotes';
import { Documents, Policies, PolicyDetail, ReviewQueue } from './pages/Policies';
import { ClaimDetail, ClaimNewRoute, Claims } from './pages/Claims';
import { ClaimIntakePage } from './pages/ClaimIntake';
import { Billing } from './pages/Billing';
import { NotificationSettings, Notifications, Preferences, Templates } from './pages/Notifications';
import { ClientDetail, Clients } from './pages/Clients';
import { AuditLogs, SecurityEvents, UnderwritingRules, UserDetail, Users } from './pages/Admin';
import { Assistant } from './pages/Assistant';
import { KnowledgeBase } from './pages/KnowledgeBase';
import { AccountAssistant, AgentsHub } from './pages/Agents';

const ALL: Role[] = ['client', 'agent', 'admin'];
const STAFF: Role[] = ['agent', 'admin'];
const CLIENT: Role[] = ['client'];
const ADMIN: Role[] = ['admin'];

/** Every signed-in route and the roles allowed on it. */
const routes: { path: string; roles: Role[]; page: ReactNode }[] = [
  { path: '/dashboard', roles: ALL, page: <Dashboard /> },
  { path: '/profile', roles: CLIENT, page: <Profile /> },
  { path: '/products', roles: ALL, page: <Products /> },
  { path: '/products/new', roles: ADMIN, page: <ProductNew /> },
  { path: '/products/:id', roles: ALL, page: <ProductDetail /> },
  { path: '/quotes', roles: ALL, page: <Quotes /> },
  { path: '/quotes/new', roles: ALL, page: <QuoteNew /> },
  { path: '/quotes/compare', roles: ALL, page: <QuoteCompare /> },
  { path: '/quotes/:id', roles: ALL, page: <QuoteDetail /> },
  { path: '/policies', roles: ALL, page: <Policies /> },
  { path: '/policies/:id', roles: ALL, page: <PolicyDetail /> },
  { path: '/claims', roles: ALL, page: <Claims /> },
  { path: '/claims/new', roles: ALL, page: <ClaimNewRoute guided={<ClaimIntakePage />} /> },
  { path: '/claims/:id', roles: ALL, page: <ClaimDetail /> },
  { path: '/billing', roles: ALL, page: <Billing /> },
  { path: '/documents', roles: ALL, page: <Documents /> },
  { path: '/notifications', roles: ALL, page: <Notifications /> },
  { path: '/notifications/preferences', roles: ALL, page: <Preferences /> },
  { path: '/assistant', roles: ALL, page: <Assistant /> },
  { path: '/account-assistant', roles: ALL, page: <AccountAssistant /> },
  { path: '/admin/ai-agents', roles: ADMIN, page: <AgentsHub /> },
  { path: '/admin/knowledge-base', roles: ADMIN, page: <KnowledgeBase /> },
  { path: '/clients', roles: STAFF, page: <Clients /> },
  { path: '/clients/:id', roles: STAFF, page: <ClientDetail /> },
  { path: '/admin/users', roles: ADMIN, page: <Users /> },
  { path: '/admin/users/:id', roles: ADMIN, page: <UserDetail /> },
  { path: '/admin/review', roles: ADMIN, page: <ReviewQueue /> },
  { path: '/admin/underwriting', roles: ADMIN, page: <UnderwritingRules /> },
  { path: '/admin/audit', roles: ADMIN, page: <AuditLogs /> },
  { path: '/admin/security', roles: ADMIN, page: <SecurityEvents /> },
  { path: '/admin/templates', roles: ADMIN, page: <Templates /> },
  { path: '/admin/settings', roles: ADMIN, page: <NotificationSettings /> },
];

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
}

const item = (to: string, label: string, icon: IconName): NavItem => ({ to, label, icon });

/** The sidebar for each role: main items, plus an "Administration" group for admins. */
const menus: Record<Role, { main: NavItem[]; admin: NavItem[] }> = {
  client: {
    main: [
      item('/dashboard', 'Dashboard', 'dashboard'),
      item('/products', 'Products', 'package'),
      item('/quotes', 'Quotes', 'quote'),
      item('/policies', 'Policies', 'shield'),
      item('/claims', 'Claims', 'claim'),
      item('/billing', 'Billing', 'card'),
      item('/documents', 'Documents', 'folder'),
      item('/notifications', 'Notifications', 'bell'),
      item('/assistant', 'AI assistant', 'chat'),
      item('/account-assistant', 'Account assistant', 'sparkle'),
      item('/profile', 'Profile', 'user'),
    ],
    admin: [],
  },
  agent: {
    main: [
      item('/dashboard', 'Dashboard', 'dashboard'),
      item('/clients', 'Clients', 'users'),
      item('/products', 'Products', 'package'),
      item('/quotes', 'Quotes', 'quote'),
      item('/policies', 'Policies', 'shield'),
      item('/claims', 'Claims', 'claim'),
      item('/billing', 'Billing', 'card'),
      item('/documents', 'Documents', 'folder'),
      item('/notifications', 'Notifications', 'bell'),
      item('/assistant', 'AI assistant', 'chat'),
      item('/account-assistant', 'Account assistant', 'sparkle'),
    ],
    admin: [],
  },
  admin: {
    main: [
      item('/dashboard', 'Dashboard', 'dashboard'),
      item('/clients', 'Clients', 'users'),
      item('/products', 'Products', 'package'),
      item('/policies', 'Policies', 'shield'),
      item('/claims', 'Claims', 'claim'),
      item('/billing', 'Payments', 'card'),
      item('/documents', 'Documents', 'folder'),
      item('/notifications', 'Notifications', 'bell'),
      item('/assistant', 'AI assistant', 'chat'),
      item('/account-assistant', 'Account assistant', 'sparkle'),
    ],
    admin: [
      item('/admin/review', 'Review queue', 'review'),
      item('/admin/ai-agents', 'AI agents', 'sparkle'),
      item('/admin/knowledge-base', 'Knowledge base', 'book'),
      item('/admin/users', 'Users', 'user'),
      item('/admin/underwriting', 'Underwriting', 'sliders'),
      item('/admin/audit', 'Audit logs', 'list'),
      item('/admin/security', 'Security events', 'lock'),
      item('/admin/templates', 'Templates', 'mail'),
      item('/admin/settings', 'Settings', 'settings'),
    ],
  },
};

interface SessionResponse {
  authenticated: boolean;
  csrfToken?: string;
  user?: User;
}

export function App() {
  const [session, setSession] = useState<SessionResponse>();
  const [error, setError] = useState<unknown>();

  useEffect(() => {
    api<SessionResponse>('/auth/session').then((s) => {
      setCsrfToken(s.csrfToken ?? '');
      setSession(s);
    }, setError);
  }, []);

  if (error) {
    return (
      <PublicLayout>
        <ErrorNote error={error} />
      </PublicLayout>
    );
  }
  if (!session) {
    return (
      <main className="public-main">
        <LoadingState />
      </main>
    );
  }
  const user = session.authenticated && session.user ? session.user : null;

  const pages = (
    <Routes>
      <Route path="/" element={user ? <Navigate to="/dashboard" replace /> : <Landing />} />
      <Route path="/register" element={<Register />} />
      {routes.map((r) => (
        <Route
          key={r.path}
          path={r.path}
          element={
            <Guard user={user} roles={r.roles}>
              {r.page}
            </Guard>
          }
        />
      ))}
      <Route path="*" element={<NotFound />} />
    </Routes>
  );

  return (
    <UserContext.Provider value={user}>
      <ToastProvider>
        {user ? <AppLayout user={user}>{pages}</AppLayout> : <PublicLayout>{pages}</PublicLayout>}
      </ToastProvider>
    </UserContext.Provider>
  );
}

/** Not signed in -> sign-in prompt; wrong role -> permission denied; otherwise the page. */
export function Guard({ user, roles, children }: { user: User | null; roles: Role[]; children: ReactNode }) {
  if (!user) return <Landing />;
  if (!roles.includes(user.role)) return <Forbidden />;
  return <>{children}</>;
}

function Brand() {
  return (
    <Link to="/" className="brand">
      <span className="brand-mark">
        <Icon name="shield" size={16} />
      </span>
      Northstar
    </Link>
  );
}

function PublicLayout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <>
      <header className="public-top">
        <Brand />
        {pathname !== '/register' && <Link to="/register">Create an account</Link>}
      </header>
      <main className="public-main" id="main">
        {children}
      </main>
    </>
  );
}

function AppLayout({ user, children }: { user: User; children: ReactNode }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const { pathname } = useLocation();
  const sidebarRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  // Close the drawer after navigating.
  useEffect(() => setDrawerOpen(false), [pathname]);

  // While the drawer is open: focus its first link, and Escape closes it.
  useEffect(() => {
    if (!drawerOpen) return;
    sidebarRef.current?.querySelector<HTMLElement>('a')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  return (
    <div className={`shell${drawerOpen ? ' drawer-open' : ''}`}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="sidebar" id="sidebar" ref={sidebarRef}>
        <div className="sidebar-head">
          <Brand />
          <Button
            kind="ghost"
            className="btn-icon drawer-close"
            aria-label="Close menu"
            onClick={() => setDrawerOpen(false)}
          >
            <Icon name="close" />
          </Button>
        </div>
        <Menu role={user.role} />
        <div className="sidebar-foot">
          <Icon name="lock" size={14} />
          <span>
            Secure session · <span className="role-tag">{ROLE_TEXT[user.role]}</span>
          </span>
        </div>
      </div>
      <div className="backdrop" onClick={() => setDrawerOpen(false)} />
      <div className="main-col">
        <header className="topbar">
          <Button
            ref={menuButtonRef}
            kind="ghost"
            className="btn-icon menu-button"
            aria-label="Open menu"
            aria-expanded={drawerOpen}
            aria-controls="sidebar"
            onClick={() => setDrawerOpen(true)}
          >
            <Icon name="menu" />
          </Button>
          <Breadcrumb role={user.role} pathname={pathname} />
          <div className="topbar-actions">
            <Bell pathname={pathname} />
            <ProfileMenu user={user} />
          </div>
        </header>
        <main className="content" id="main" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}

function Menu({ role }: { role: Role }) {
  const { main, admin } = menus[role];
  const links = (items: NavItem[]) => (
    <ul>
      {items.map((i) => (
        <li key={i.to}>
          <NavLink to={i.to}>
            <Icon name={i.icon} />
            {i.label}
          </NavLink>
        </li>
      ))}
    </ul>
  );
  return (
    <nav className="nav" aria-label="Main">
      {links(main)}
      {admin.length > 0 && (
        <>
          <p className="nav-heading" id="nav-admin">
            Administration
          </p>
          <div role="group" aria-labelledby="nav-admin">
            {links(admin)}
          </div>
        </>
      )}
    </nav>
  );
}

const ROLE_TEXT: Record<Role, string> = { client: 'Client', agent: 'Agent', admin: 'Admin' };

const SUBPAGES: Record<string, string> = { new: 'New', compare: 'Compare', preferences: 'Preferences' };

/** "Policies › Details": the nav item the current path belongs to, plus a sub-page label. */
function Breadcrumb({ role, pathname }: { role: Role; pathname: string }) {
  const { main, admin } = menus[role];
  const match = [...main, ...admin]
    .filter((i) => pathname === i.to || pathname.startsWith(i.to + '/'))
    .sort((a, b) => b.to.length - a.to.length)[0];
  if (!match) return <div className="breadcrumb" />;
  const rest = pathname.slice(match.to.length + 1);
  const crumbs = [
    ...(admin.includes(match) ? ['Administration'] : []),
    match.label,
    ...(rest ? [SUBPAGES[rest] ?? 'Details'] : []),
  ];
  return (
    <nav className="breadcrumb" aria-label="Breadcrumb">
      <ol>
        {crumbs.map((c, i) => (
          <li key={c} aria-current={i === crumbs.length - 1 ? 'page' : undefined}>
            {i > 0 && <Icon name="chevronRight" size={14} />}
            {i === crumbs.length - 2 && rest ? <Link to={match.to}>{c}</Link> : c}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** Bell icon linking to the inbox, with the unread count (re-checked on each navigation). */
function Bell({ pathname }: { pathname: string }) {
  // Bump a counter whenever the path changes, so the count is fetched again.
  const [seen, setSeen] = useState(pathname);
  const [tick, setTick] = useState(0);
  if (seen !== pathname) {
    setSeen(pathname);
    setTick(tick + 1);
  }
  const { data } = useApi<Page<unknown>>('/api/v1/notifications?unread=true&channel=in_app&pageSize=1', tick);
  const unread = data?.page.totalItems ?? 0;
  return (
    <Link
      to="/notifications"
      className="btn btn-ghost btn-icon bell"
      aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
    >
      <Icon name="bell" />
      {unread > 0 && (
        <span className="bell-count" aria-hidden="true">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
}

function ProfileMenu({ user }: { user: User }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const initials = user.name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  // Close on a click outside or on Escape.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  async function logout() {
    setBusy(true);
    const result = await api<{ logoutUrl?: string }>('/auth/logout', { method: 'POST' }).catch(() => ({}));
    browser.go((result as { logoutUrl?: string }).logoutUrl ?? '/');
  }

  return (
    <div className="profile" ref={ref}>
      <button
        ref={buttonRef}
        type="button"
        className="profile-button"
        aria-expanded={open}
        aria-controls="profile-menu"
        onClick={() => setOpen(!open)}
      >
        <span className="avatar" aria-hidden="true">
          {initials || '?'}
        </span>
        <span className="profile-name">{user.name}</span>
        <span className="sr-only">Account menu</span>
        <Icon name="chevronDown" size={16} />
      </button>
      {open && (
        <div className="popover" id="profile-menu">
          <div className="popover-head">
            <strong>{user.name}</strong>
            <small>{user.email}</small>
            <div>
              <span className="badge">{user.role}</span>
            </div>
          </div>
          {user.role === 'client' && (
            <Link to="/profile" onClick={() => setOpen(false)}>
              <Icon name="user" size={16} /> My profile
            </Link>
          )}
          <Link to="/notifications/preferences" onClick={() => setOpen(false)}>
            <Icon name="bell" size={16} /> Notification preferences
          </Link>
          <button type="button" className="popover-item" onClick={logout} disabled={busy}>
            <Icon name="logout" size={16} /> {busy ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      )}
    </div>
  );
}
