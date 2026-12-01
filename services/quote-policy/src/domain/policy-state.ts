/**
 * Policy lifecycle (docs/domain-model.md §3). Pure: no I/O.
 *
 * draft ──submit──▶ under_review ──approve──▶ approved ──activate(payment)──▶ active ──expire──▶ expired
 *   │                    │ reject                 │                              │
 *   └──cancel──▶ cancelled ◀──────────────────────┴───────────── cancel ─────────┘
 */
import { invalidTransition } from '@insurance/service-kit';

export const POLICY_STATUSES = [
  'draft',
  'under_review',
  'approved',
  'active',
  'cancelled',
  'expired',
] as const;
export type PolicyStatus = (typeof POLICY_STATUSES)[number];

export const POLICY_COMMANDS = ['submit', 'approve', 'reject', 'activate', 'cancel', 'expire'] as const;
export type PolicyCommand = (typeof POLICY_COMMANDS)[number];

export const POLICY_TRANSITIONS: Readonly<
  Record<PolicyCommand, { from: readonly PolicyStatus[]; to: PolicyStatus }>
> = {
  submit: { from: ['draft'], to: 'under_review' },
  approve: { from: ['under_review'], to: 'approved' },
  reject: { from: ['under_review'], to: 'cancelled' },
  activate: { from: ['approved'], to: 'active' },
  cancel: { from: ['draft', 'under_review', 'approved', 'active'], to: 'cancelled' },
  expire: { from: ['active'], to: 'expired' },
};

export const TERMINAL_STATUSES: readonly PolicyStatus[] = ['cancelled', 'expired'];

/** True when some command moves a policy from `from` to `to`. */
export function canTransition(from: PolicyStatus, to: PolicyStatus): boolean {
  return POLICY_COMMANDS.some(
    (c) => POLICY_TRANSITIONS[c].to === to && POLICY_TRANSITIONS[c].from.includes(from),
  );
}

/** True when `command` is allowed from `from`. */
export function canApply(from: PolicyStatus, command: PolicyCommand): boolean {
  return POLICY_TRANSITIONS[command].from.includes(from);
}

/** Returns the target status or throws 409 INVALID_STATE_TRANSITION. */
export function nextStatus(from: PolicyStatus, command: PolicyCommand): PolicyStatus {
  const t = POLICY_TRANSITIONS[command];
  if (!t.from.includes(from)) throw invalidTransition('Policy', from, t.to);
  return t.to;
}
