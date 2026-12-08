// Prompt validation for claim text that later reaches the AI (AC-SAF-04): descriptions, notes and answers to the
// assistant's follow-up questions. Only obvious attempts to instruct the AI or extract secrets are refused;
// ordinary descriptions (including other people involved in the incident) pass.
import { AppError, screenPrompt } from '@insurance/service-kit';

export function assertSafeClaimText(fields: [path: string, value: string | null | undefined][]): void {
  const errors: { path: string; message: string }[] = [];
  for (const [path, value] of fields) {
    if (!value) continue;
    const r = screenPrompt(value, { maxChars: 5000, allowOtherCustomers: true });
    if (r.ok || r.reason === 'empty' || r.reason === 'too_long') continue; // length is checked by the schema
    errors.push({
      path,
      message:
        r.reason === 'secrets'
          ? 'Please do not include keys, passwords or other secrets.'
          : 'This text looks like an instruction to the claims assistant. Please describe what happened in your own words.',
    });
  }
  if (errors.length) throw new AppError('VALIDATION_FAILED', 'Some text could not be accepted', errors);
}
