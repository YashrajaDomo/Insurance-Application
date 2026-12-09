// The AI agents UI: account assistant chat (suggestions, record links, basic-mode notice, history, retry) and the
// admin Policy Approval / Fraud Check panels.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { UserContext } from '../src/hooks';
import { AccountAssistant, FraudCheckCard, PolicyReviewCard } from '../src/pages/Agents';
import { ToastProvider } from '../src/ui/Toast';
import type { AccountAssistantReply, FraudCheck, PolicyReview, Role } from '../src/types';
import { json, mockFetch } from './helpers';

function renderWith(node: React.ReactNode, role: Role = 'client') {
  return render(
    <MemoryRouter>
      <UserContext.Provider value={{ id: 'u1', role, email: 'u@x', name: 'Carol Client' }}>
        <ToastProvider>{node}</ToastProvider>
      </UserContext.Provider>
    </MemoryRouter>,
  );
}

const reply: AccountAssistantReply = {
  answer: 'You have **1** claim:\n- CLM-2026-000001: submitted',
  mode: 'basic',
  toolsUsed: ['list_claims'],
  records: [{ type: 'claim', id: 'c1', label: 'CLM-2026-000001', status: 'submitted' }],
};

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('Account assistant', () => {
  it('[AC-AGT-11] shows the basic-mode notice, sends a suggestion and links the records it used', async () => {
    const fetch = mockFetch((url) =>
      url.endsWith('/status') ? json({ aiConfigured: false, model: null, agents: [] }) : json(reply),
    );
    renderWith(<AccountAssistant />);
    expect(await screen.findByText(/basic mode/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'What is the status of my claims?' }));
    const link = await screen.findByRole('link', { name: /CLM-2026-000001/ });
    expect(link.getAttribute('href')).toBe('/claims/c1');
    expect(screen.getByText('1').tagName).toBe('STRONG');
    expect(screen.getByText(/Basic mode \(no AI\) · looked up List claims/)).toBeTruthy();
    const call = fetch.mock.calls.find(([u]) => String(u).endsWith('/chat'))!;
    expect(JSON.parse(call[1]!.body as string)).toEqual({
      message: 'What is the status of my claims?',
      history: [],
    });
  });

  it('[AC-AGT-09] sends history with follow-ups and retries after an error', async () => {
    let fail = true;
    const fetch = mockFetch((url) => {
      if (url.endsWith('/status')) return json({ aiConfigured: true, model: 'azure:gpt-5-nano', agents: [] });
      return fail ? json({ detail: 'Service unavailable' }, 503) : json({ ...reply, mode: 'ai' });
    });
    renderWith(<AccountAssistant />);
    const box = screen.getByLabelText('Your question');
    await userEvent.type(box, 'my claims{Enter}');
    expect(await screen.findByRole('alert')).toBeTruthy();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(await screen.findByText(/AI agent/)).toBeTruthy();
    await userEvent.type(box, 'and invoices?{Enter}');
    await screen.findAllByText(/AI agent/);
    const last = JSON.parse(fetch.mock.calls.at(-1)![1]!.body as string);
    expect(last.history).toEqual([
      { role: 'user', content: 'my claims' },
      { role: 'assistant', content: reply.answer },
    ]);
    expect(screen.queryByText(/basic mode/)).toBeNull();
  });
});

const review: PolicyReview = {
  policyId: 'p1',
  policyNumber: 'POL-2026-000001',
  clientId: 'c1',
  clientName: 'Carol Client',
  productName: 'Auto',
  premiumMinor: 60000,
  currency: 'USD',
  policyStatus: 'under_review',
  status: 'completed',
  recommendation: 'needs_more_info',
  confidence: 0.55,
  summary: 'The premium is unusually high.',
  reasons: ['Clean payment history'],
  concerns: ['Premium is 4x base'],
  missingInformation: [],
  checks: [{ code: 'premium_level', outcome: 'warn', detail: 'Premium is 4.0x the base premium.' }],
  corrections: ['Confidence 0.55 is below 0.6, so "approve" became "needs_more_info".'],
  model: 'azure:gpt-5-nano',
  aiError: null,
  requiresAdminReview: true,
  adminDecision: null,
  followedAi: null,
  attempts: 1,
  requestedAt: '2026-12-09T10:00:00Z',
  completedAt: '2026-12-09T10:00:05Z',
};

const fraud: FraudCheck = {
  claimId: 'k1',
  claimNumber: 'CLM-2026-000001',
  policyNumber: 'POL-2026-000001',
  clientId: 'c1',
  clientName: 'Carol Client',
  claimedAmountMinor: 250000,
  currency: 'USD',
  incidentDate: '2026-12-01',
  claimStatus: 'submitted',
  status: 'unavailable',
  riskLevel: 'high',
  score: 70,
  summary: 'Rules-only check (no ai model is configured). 2 warning sign(s) found.',
  signals: [
    {
      code: 'duplicate_document_other_client',
      weight: 40,
      detail: 'A document file is identical to one uploaded by 1 other client(s).',
    },
    {
      code: 'very_early_claim',
      weight: 30,
      detail: 'The incident happened 2 day(s) after the policy started.',
    },
  ],
  concerns: [],
  recommendedActions: ['Ask for proof of when the incident happened.'],
  corrections: [],
  model: null,
  aiError: 'No AI model is configured.',
  adminDecision: null,
  runs: 1,
  attempts: 1,
  requestedAt: null,
  completedAt: null,
};

describe('Admin agent panels', () => {
  it('[AC-AGT-01][AC-AGT-03] the policy review shows the recommendation, corrections and checks; re-run queues it', async () => {
    const fetch = mockFetch((url, init) =>
      init.method === 'POST' ? json({ policyId: 'p1', status: 'pending' }, 202) : json(review),
    );
    renderWith(<PolicyReviewCard policyId="p1" />, 'admin');
    expect(await screen.findByText('Recommends: Needs more information')).toBeTruthy();
    expect(screen.getByText('Confidence 55%')).toBeTruthy();
    expect(screen.getByText(/Safety checks adjusted/)).toBeTruthy();
    expect(screen.getByText(/Automatic checks \(1 flagged\)/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Re-run/ }));
    expect(
      fetch.mock.calls.some(
        ([u, i]) => String(u) === '/api/v1/policy-reviews/p1/rerun' && i?.method === 'POST',
      ),
    ).toBe(true);
  });

  it('[AC-AGT-05][AC-AGT-06] the fraud check shows the risk, score meter, signals and suggested checks', async () => {
    mockFetch(() => json(fraud));
    renderWith(<FraudCheckCard claimId="k1" />, 'admin');
    expect(await screen.findByText('Risk: High')).toBeTruthy();
    expect(screen.getByLabelText('Risk score 70 of 100')).toBeTruthy();
    expect(screen.getByText('Rules only')).toBeTruthy();
    expect(screen.getByText(/identical to one uploaded/)).toBeTruthy();
    expect(screen.getByText('Ask for proof of when the incident happened.')).toBeTruthy();
  });

  it('[AC-AGT-08] shows a friendly empty state when no result exists yet', async () => {
    mockFetch(() => json({ detail: 'Fraud check not found' }, 404));
    renderWith(<FraudCheckCard claimId="k1" />, 'admin');
    expect(await screen.findByText(/No fraud check yet/)).toBeTruthy();
  });
});
