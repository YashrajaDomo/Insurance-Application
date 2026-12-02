// Loading, empty, error, permission-denied and not-found states, shared by every page (AC-UI-01).
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api';
import { Icon, type IconName } from './Icon';

interface Props {
  loading?: boolean;
  error?: unknown;
  empty?: boolean;
  emptyText?: string;
  /** Optional call to action shown in the empty state (e.g. a "New claim" link). */
  emptyAction?: ReactNode;
  children?: ReactNode;
}

export function PageState({
  loading,
  error,
  empty,
  emptyText = 'Nothing here yet.',
  emptyAction,
  children,
}: Props) {
  if (loading) return <LoadingState />;
  if (error) {
    if (error instanceof ApiError && error.status === 403) return <Forbidden />;
    if (error instanceof ApiError && error.status === 404) return <NotFound />;
    return <ErrorNote error={error} />;
  }
  if (empty) return <EmptyState text={emptyText} action={emptyAction} />;
  return <>{children}</>;
}

/** Skeleton lines while data loads. */
export function LoadingState({ lines = 4 }: { lines?: number }) {
  return (
    <div className="skeleton" role="status">
      <span className="sr-only">Loading…</span>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} aria-hidden="true" />
      ))}
    </div>
  );
}

export function EmptyState({
  text,
  title,
  icon = 'inbox',
  action,
  compact = false,
}: {
  text: string;
  title?: string;
  icon?: IconName;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={`empty${compact ? ' compact' : ''}`}>
      {!compact && <Icon name={icon} size={28} />}
      {title && <strong>{title}</strong>}
      <p>{text}</p>
      {action}
    </div>
  );
}

export function Forbidden() {
  return (
    <div className="state-page">
      <div className="alert alert-warning" role="alert">
        <Icon name="lock" />
        <div>
          <strong>Permission denied</strong>
          <p>Your account does not have access to this page.</p>
        </div>
      </div>
    </div>
  );
}

export function NotFound() {
  return (
    <EmptyState
      icon="search"
      title="Not found"
      text="It may not exist, or you may not have access to it."
      action={<Link to="/">Go to the dashboard</Link>}
    />
  );
}

/** An error box: the problem detail, unmatched field errors, and the correlation ID in small text. */
export function ErrorNote({ error, shownFields = [] }: { error: unknown; shownFields?: string[] }) {
  if (!error) return null;
  const isApi = error instanceof ApiError;
  const forbidden = isApi && error.status === 403;
  const message = error instanceof Error ? error.message : 'Something went wrong.';
  const other = isApi ? error.errors.filter((e) => !shownFields.includes(e.path)) : [];
  return (
    <div className="alert alert-danger" role="alert">
      <Icon name="alert" />
      <div>
        <strong>{forbidden ? 'Permission denied' : message}</strong>
        {forbidden && <p>{message}</p>}
        {other.length > 0 && (
          <ul>
            {other.map((e) => (
              <li key={e.path + e.message}>
                {e.path}: {e.message}
              </li>
            ))}
          </ul>
        )}
        {isApi && error.correlationId && (
          <small className="correlation">Reference: {error.correlationId}</small>
        )}
      </div>
    </div>
  );
}

/** A short success / info message inside a form or card. */
export function Notice({
  tone = 'success',
  children,
}: {
  tone?: 'success' | 'info' | 'warning';
  children: ReactNode;
}) {
  return (
    <div className={`alert alert-${tone}`} role="status">
      <Icon name={tone === 'success' ? 'check' : tone === 'warning' ? 'alert' : 'info'} />
      <div>{children}</div>
    </div>
  );
}
