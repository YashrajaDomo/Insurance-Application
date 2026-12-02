// Layout building blocks: a white Card with an optional header, the PageHeader at the top of each page,
// and the StatCard used on dashboards.
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Icon, type IconName } from './Icon';

export function Card({
  title,
  actions,
  className = '',
  children,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`card ${className}`.trim()}>
      {(title || actions) && (
        <div className="card-head">
          {title && <h2>{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  back,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** A "back to list" link shown above the title on detail pages. */
  back?: { to: string; label: string };
}) {
  return (
    <header className="page-header">
      <div>
        {back && (
          <Link className="back-link" to={back.to}>
            <Icon name="chevronLeft" size={16} /> {back.label}
          </Link>
        )}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  );
}

/** One number on a dashboard; the whole card links to the list behind it. */
export function StatCard({
  label,
  value,
  note,
  icon,
  to,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  icon: IconName;
  to: string;
}) {
  return (
    <Link className="card stat" to={to}>
      <span className="stat-label">
        <Icon name={icon} size={16} /> {label}
      </span>
      <span className="stat-value">{value}</span>
      {note && <span className="stat-note">{note}</span>}
    </Link>
  );
}
