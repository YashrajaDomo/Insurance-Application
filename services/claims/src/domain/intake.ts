// Guided claim intake (AC-CLM-09): which steps are done and whether the draft can be submitted. Pure functions.
import type { ChecklistItem } from './required-documents.js';

export const INTAKE_STEPS = [
  'policy',
  'personal_info',
  'policy_review',
  'incident',
  'documents',
  'history',
] as const;
export type IntakeStep = (typeof INTAKE_STEPS)[number];

export interface IntakeState {
  status: 'open' | 'submitted' | 'abandoned';
  policyId: string | null;
  coverageCode: string | null;
  incidentDate: string | null;
  description: string | null;
  claimedAmountMinor: number | null;
  personalInfoConfirmedAt: string | null;
  policyReviewedAt: string | null;
  priorClaimsAnswer: 'none' | 'related' | 'unrelated' | null;
  documentCount: number;
}

export interface StepStatus {
  step: IntakeStep;
  done: boolean;
}

/**
 * Step completion. Documents count as done when at least one file is attached and no required document is
 * known to be missing; files still being read do not block (the assessor sees them).
 */
export function intakeSteps(s: IntakeState, checklist: ChecklistItem[]): StepStatus[] {
  const missingRequired = checklist.some((c) => c.required && c.state === 'missing');
  const done: Record<IntakeStep, boolean> = {
    policy: Boolean(s.policyId && s.coverageCode),
    personal_info: s.personalInfoConfirmedAt !== null,
    policy_review: s.policyReviewedAt !== null,
    incident: Boolean(s.incidentDate && s.description && s.claimedAmountMinor),
    documents: s.documentCount > 0 && !missingRequired,
    history: s.priorClaimsAnswer !== null,
  };
  return INTAKE_STEPS.map((step) => ({ step, done: done[step] }));
}

/** The first step that is not done, or null when the draft is complete. */
export function nextStep(steps: StepStatus[]): IntakeStep | null {
  return steps.find((s) => !s.done)?.step ?? null;
}

/** Field errors that block submission (in addition to the AC-CLM-01 rules applied on submit). */
export function submissionBlockers(steps: StepStatus[]): { path: string; message: string }[] {
  const labels: Record<IntakeStep, string> = {
    policy: 'choose the policy and coverage',
    personal_info: 'confirm your personal details',
    policy_review: 'review your policy',
    incident: 'describe the incident (date, description and amount)',
    documents: 'upload the required documents',
    history: 'answer the question about previous claims',
  };
  return steps.filter((s) => !s.done).map((s) => ({ path: s.step, message: `Please ${labels[s.step]}.` }));
}
