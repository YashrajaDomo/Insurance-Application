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
  // Claim intake and AI assessment (admin-facing recommendation tones).
  abandoned: 'neutral',
  approve: 'success',
  reject: 'danger',
  needs_more_info: 'warning',
  queued: 'info',
  running: 'info',
  completed: 'success',
  unavailable: 'neutral',
  reading: 'info',
  analyzed: 'success',
  unreadable: 'danger',
  not_analyzed: 'neutral',
  satisfied: 'success',
  missing: 'danger',
  pass: 'success',
  warn: 'warning',
  fail: 'danger',
  // Identity (KYC) verification.
  verified: 'success',
  needs_manual_review: 'warning',
};

export function StatusBadge({ status }: { status: string | null | undefined }) {
  if (!status) return <span>—</span>;
  return <span className={`badge badge-${tone[status] ?? 'neutral'}`}>{label(status)}</span>;
}
