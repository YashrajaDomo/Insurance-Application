// A button with a visual kind, an optional small size, and a busy state that shows a spinner and blocks clicks.
import type { ComponentProps } from 'react';

interface Props extends ComponentProps<'button'> {
  kind?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'md' | 'sm';
  busy?: boolean;
}

export function Button({
  kind = 'secondary',
  size = 'md',
  busy = false,
  disabled,
  className = '',
  type = 'button',
  children,
  ...rest
}: Props) {
  return (
    <button
      {...rest}
      type={type}
      className={`btn btn-${kind}${size === 'sm' ? ' btn-sm' : ''} ${className}`.trim()}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
    >
      {busy && <span className="spinner" aria-hidden="true" />}
      {children}
    </button>
  );
}
