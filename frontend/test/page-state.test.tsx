// The shared page states every page uses: loading, empty, error, permission denied, validation.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api';
import { Field } from '../src/ui/Field';
import { ErrorNote, PageState } from '../src/ui/PageState';

describe('PageState', () => {
  it('[AC-UI-01] shows a loading state', () => {
    render(<PageState loading>content</PageState>);
    expect(screen.getByRole('status').textContent).toContain('Loading');
    expect(screen.queryByText('content')).toBeNull();
  });

  it('[AC-UI-01] shows an empty state with its text', () => {
    render(
      <PageState empty emptyText="No claims.">
        content
      </PageState>,
    );
    expect(screen.getByText('No claims.')).toBeTruthy();
  });

  it('[AC-UI-01] shows the error detail and correlation id', () => {
    render(
      <PageState error={new ApiError('Service unavailable', 503, 'DEPENDENCY_UNAVAILABLE', 'corr-1')} />,
    );
    expect(screen.getByRole('alert').textContent).toContain('Service unavailable');
    expect(screen.getByText('Reference: corr-1')).toBeTruthy();
  });

  it('[AC-UI-01] shows permission denied for a 403', () => {
    render(<PageState error={new ApiError('Forbidden', 403, 'FORBIDDEN')} />);
    expect(screen.getByText('Permission denied')).toBeTruthy();
  });

  it('[AC-UI-01] shows the content when there is data', () => {
    render(<PageState>content</PageState>);
    expect(screen.getByText('content')).toBeTruthy();
  });

  it('[AC-UI-01] shows validation errors next to the field and lists the rest', () => {
    const error = new ApiError('Invalid input', 400, 'VALIDATION_FAILED', 'corr-2', [
      { path: 'email', message: 'Email already registered' },
      { path: 'other', message: 'Something else' },
    ]);
    render(
      <>
        <Field label="Email" error="Email already registered">
          <input />
        </Field>
        <ErrorNote error={error} shownFields={['email']} />
      </>,
    );
    expect(screen.getAllByText(/Email already registered/)).toHaveLength(1);
    expect(screen.getByText('other: Something else')).toBeTruthy();
  });
});
