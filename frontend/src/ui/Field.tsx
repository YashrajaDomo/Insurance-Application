// A labelled form field: label (with required marker), the control, a hint and an error message.
// The single child control gets an id, aria-required, aria-describedby and aria-invalid wired up automatically
// (aria-required, not required, so our own validation messages show instead of the browser's).
import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from 'react';

interface Props {
  label: string;
  error?: string;
  hint?: string;
  required?: boolean;
  children: ReactNode;
}

type ControlProps = {
  id?: string;
  'aria-required'?: boolean;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
};

export function Field({ label, error, hint, required, children }: Props) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = error ? errorId : hint ? hintId : undefined;
  const control = isValidElement(children)
    ? cloneElement(children as ReactElement<ControlProps>, {
        id,
        'aria-required': required || undefined,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : undefined,
      })
    : children;

  return (
    <div className={`field${error ? ' has-error' : ''}`}>
      <label className="field-label" htmlFor={id}>
        {label}
        {required && (
          <span className="req" aria-hidden="true">
            *
          </span>
        )}
      </label>
      {control}
      {hint && !error && (
        <small id={hintId} className="field-hint">
          {hint}
        </small>
      )}
      {error && (
        <small id={errorId} className="field-error" role="alert">
          {error}
        </small>
      )}
    </div>
  );
}
