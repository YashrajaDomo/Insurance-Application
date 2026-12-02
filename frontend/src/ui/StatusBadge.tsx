// A coloured pill for a record status (active, under_review, failed, ...).
import { label } from '../format';

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

// success = done/good, warning = needs someone's action, info = in progress, danger = failed/stopped.
const tone: Record<string, Tone> = {
  active: 'success',
  approved: 'success',
  paid: 'success',
  succeeded: 'success',
  quoted: 'info',
  sent: 'success',
  success: 'success',
  draft: 'neutral',
  converted: 'neutral',
  refunded: 'neutral',
  partially_refunded: 'neutral',
  void: 'neutral',
  retired: 'neutral',
  expired: 'neutral',
  submitted: 'warning',
  open: 'warning',
  pending: 'warning',
  under_review: 'info',
  indexed: 'success',
  uploaded: 'warning',
  processing: 'info',
  cancelled: 'danger',
  rejected: 'danger',
  failed: 'danger',
  suspended: 'danger',
  deactivated: 'danger',
  denied: 'danger',
  failure: 'danger',
};

export function StatusBadge({ status }: { status: string | null | undefined }) {
  if (!status) return <span>—</span>;
  return <span className={`badge badge-${tone[status] ?? 'neutral'}`}>{label(status)}</span>;
}
