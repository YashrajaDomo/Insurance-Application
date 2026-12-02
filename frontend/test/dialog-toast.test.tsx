// ConfirmDialog (accessible modal for irreversible actions) and toasts (aria-live success/failure messages).
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from '../src/ui/Dialog';
import { ToastProvider, useToast } from '../src/ui/Toast';

function renderDialog() {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <ConfirmDialog
      title="Cancel this policy?"
      confirmLabel="Cancel policy"
      tone="danger"
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p>This cannot be undone.</p>
    </ConfirmDialog>,
  );
  return { onConfirm, onCancel };
}

describe('ConfirmDialog', () => {
  it('is a labelled modal dialog that focuses the safe choice first', () => {
    renderDialog();
    const dialog = screen.getByRole('dialog', { name: 'Cancel this policy?' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  });

  it('confirms only when the confirm button is pressed', async () => {
    const { onConfirm, onCancel } = renderDialog();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel policy' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('closes on Escape and keeps Tab inside the dialog', async () => {
    const { onConfirm, onCancel } = renderDialog();
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel policy' }));
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

function SaveButton() {
  const toast = useToast();
  return (
    <>
      <button onClick={() => toast('Policy approved.')}>ok</button>
      <button onClick={() => toast('Payment provider unavailable', 'error')}>fail</button>
    </>
  );
}

describe('Toast', () => {
  it('announces success and failure messages in a live region and can be dismissed', async () => {
    const { container } = render(
      <ToastProvider>
        <SaveButton />
      </ToastProvider>,
    );
    const region = container.querySelector('[aria-live="polite"]')!;
    await userEvent.click(screen.getByRole('button', { name: 'ok' }));
    await userEvent.click(screen.getByRole('button', { name: 'fail' }));
    expect(region.textContent).toContain('Policy approved.');
    expect(region.querySelector('.toast-error')?.textContent).toContain('Payment provider unavailable');

    await userEvent.click(screen.getAllByRole('button', { name: 'Dismiss' })[0]!);
    expect(region.textContent).not.toContain('Policy approved.');
  });
});
