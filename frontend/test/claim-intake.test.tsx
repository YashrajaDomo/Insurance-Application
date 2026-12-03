// The guided claim chat (client) and the AI assessment panel (admin): steps, tailored documents, resume, the
// client never seeing a verdict, the admin's override warning, and the multi-file uploader's retry.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import { ApiError } from '../src/api';
import { UserContext } from '../src/hooks';
import { ClaimDetail } from '../src/pages/Claims';
import { ClaimIntakePage } from '../src/pages/ClaimIntake';
import { FileDrop } from '../src/ui/FileDrop';
import { ToastProvider } from '../src/ui/Toast';
import type { ClaimAssessment, ClaimIntake, Role } from '../src/types';
import { emptyPage, json, mockFetch } from './helpers';

const POLICY = {
  id: 'p1',
  policyNumber: 'POL-2026-000001',
  clientId: 'c1',
  clientName: null,
  quoteId: 'q1',
  productName: 'Standard Auto',
  coverages: [
    { code: 'COLL', name: 'Collision', limitMinor: 1_000_000, premiumMinor: 1 },
    { code: 'THEFT', name: 'Theft', limitMinor: 200_000, premiumMinor: 1 },
  ],
  premiumMinor: 50_000,
  currency: 'USD',
  termMonths: 12,
  status: 'active',
  effectiveDate: '2026-01-01',
  expiryDate: '2026-12-31',
  renewalDate: null,
  decisionReason: null,
  cancellationReason: null,
  createdAt: '2026-01-01T00:00:00Z',
};

const STEPS = ['policy', 'personal_info', 'policy_review', 'incident', 'documents', 'history'] as const;

function intake(over: Partial<ClaimIntake> = {}): ClaimIntake {
  const doneUntil =
    over.nextStep === undefined ? 1 : over.nextStep === null ? 6 : STEPS.indexOf(over.nextStep);
  return {
    id: 'i1',
    clientId: 'c1',
    status: 'open',
    policyId: 'p1',
    policyNumber: POLICY.policyNumber,
    productName: 'Standard Auto',
    productLine: 'auto',
    coverageCode: 'COLL',
    coverageName: 'Collision',
    coverageLimitMinor: 1_000_000,
    deductibleMinor: 50_000,
    currency: 'USD',
    incidentDate: null,
    description: null,
    claimedAmountMinor: null,
    personalInfoConfirmedAt: null,
    policyReviewedAt: null,
    priorClaimsAnswer: null,
    priorClaimsNote: null,
    followUps: [],
    documents: [],
    checklist: [],
    steps: STEPS.map((step, i) => ({ step, done: i < doneUntil })),
    nextStep: 'personal_info',
    claimId: null,
    claimNumber: null,
    submittedAt: null,
    createdBy: 'c1',
    version: 2,
    createdAt: '2026-11-01T10:00:00Z',
    updatedAt: '2026-11-01T10:00:00Z',
    ...over,
  };
}

function renderAt(url: string, role: Role = 'client') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <UserContext.Provider
        value={{ id: role === 'client' ? 'c1' : `${role}-1`, role, email: 'x@x', name: 'Carol Client' }}
      >
        <ToastProvider>
          <Routes>
            <Route path="/claims/new" element={<ClaimIntakePage />} />
            <Route path="/claims/:id" element={<ClaimDetail />} />
          </Routes>
        </ToastProvider>
      </UserContext.Provider>
    </MemoryRouter>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('guided claim chat', () => {
  it('[AC-CLM-09] picking a policy and cover starts a saved draft and asks for personal details', async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    mockFetch((url, init) => {
      const method = init.method ?? 'GET';
      calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (url.startsWith('/api/v1/claim-intakes?')) return json(emptyPage);
      if (url.startsWith('/api/v1/policies?')) return json({ ...emptyPage, data: [POLICY] });
      if (url === '/api/v1/claim-intakes' && method === 'POST')
        return json(intake({ coverageCode: null }), 201);
      if (url === '/api/v1/claim-intakes/i1') return json(intake());
      if (url === '/api/v1/customers/me')
        return json({
          clientId: 'c1',
          email: 'carol@x',
          fullName: 'Carol Client',
          phone: null,
          dateOfBirth: null,
          nationalIdMasked: null,
          address: null,
          profileComplete: true,
          createdAt: '',
        });
      return json({}, 404);
    });
    renderAt('/claims/new');
    await userEvent.click(await screen.findByRole('button', { name: /Standard Auto/ }));
    await userEvent.click(screen.getByRole('button', { name: /Collision/ }));
    expect(await screen.findByText(/please check your personal details/i)).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ policyId: 'p1' });
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ coverageCode: 'COLL' });
    expect(screen.getByRole('list', { name: 'Claim steps' })).toBeTruthy();
    expect(await screen.findByText('Carol Client', { selector: 'dd' })).toBeTruthy();
  });

  it('[AC-CLM-09] offers to resume a claim in progress', async () => {
    mockFetch((url) => {
      if (url.startsWith('/api/v1/claim-intakes?')) return json({ ...emptyPage, data: [intake()] });
      if (url.startsWith('/api/v1/policies?')) return json({ ...emptyPage, data: [POLICY] });
      return json({}, 404);
    });
    renderAt('/claims/new');
    expect(await screen.findByText(/You have a claim in progress/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Continue/ })).toBeTruthy();
  });

  it('[AC-CLM-10] shows the tailored checklist and what the AI read in each document', async () => {
    const draft = intake({
      nextStep: 'documents',
      incidentDate: '2026-11-20',
      description: 'Rear-ended',
      claimedAmountMinor: 120_000,
      checklist: [
        {
          key: 'estimate',
          label: 'Repair estimate or garage invoice',
          required: true,
          state: 'satisfied',
          documentIds: ['d1'],
        },
        { key: 'photos', label: 'Photos of the damage', required: true, state: 'missing', documentIds: [] },
        {
          key: 'police',
          label: 'Police report',
          required: false,
          hint: 'Needed for injuries',
          state: 'missing',
          documentIds: [],
        },
      ],
      documents: [
        {
          documentId: 'd1',
          fileName: 'estimate.pdf',
          contentType: 'application/pdf',
          readStatus: 'analyzed',
          documentType: 'repair_estimate',
          documentDate: '2026-11-21',
          totalAmountMinor: 120_000,
          currency: 'USD',
          issues: [],
        },
        {
          documentId: 'd2',
          fileName: 'blurry.jpg',
          contentType: 'image/jpeg',
          readStatus: 'unreadable',
          documentType: 'unknown',
          documentDate: null,
          totalAmountMinor: null,
          currency: null,
          issues: ['The image is too blurry to read.'],
        },
      ],
    });
    mockFetch((url) => (url === '/api/v1/claim-intakes/i1' ? json(draft) : json({}, 404)));
    renderAt('/claims/new?intake=i1');
    expect(await screen.findByText('Repair estimate or garage invoice')).toBeTruthy();
    expect(screen.getByText('Photos of the damage')).toBeTruthy();
    expect(screen.getByText('Needed')).toBeTruthy();
    expect(screen.getByText(/Looks like a repair estimate/).textContent).toContain('$1,200.00');
    expect(screen.getByText(/upload a clearer photo/)).toBeTruthy();
    expect(screen.getByText('The image is too blurry to read.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Choose files|Drop your documents/ })).toBeTruthy();
  });

  it('[AC-CLM-13] the review and the submitted claim never show an AI verdict to the client', async () => {
    const ready = intake({
      nextStep: null,
      incidentDate: '2026-11-20',
      description: 'Rear-ended',
      claimedAmountMinor: 120_000,
      priorClaimsAnswer: 'none',
      personalInfoConfirmedAt: '2026-11-01T10:00:00Z',
      policyReviewedAt: '2026-11-01T10:00:00Z',
    });
    let submitted = false;
    mockFetch((url, init) => {
      if (url === '/api/v1/claim-intakes/i1') return json(ready);
      if (url.endsWith('/check'))
        return json({
          ready: true,
          blockers: [],
          checks: [{ key: 'policy_active', label: 'Policy active', result: 'pass', detail: 'ok' }],
          followUps: ['Was anyone injured?'],
          assistant: 'ai',
          intake: ready,
        });
      if (url.endsWith('/submit') && init.method === 'POST') {
        submitted = true;
        return json({ ...ready, status: 'submitted', claimId: 'cl1', claimNumber: 'CLM-2026-000042' }, 201);
      }
      if (url.startsWith('/api/v1/claims?')) return json(emptyPage);
      return json({}, 404);
    });
    renderAt('/claims/new?intake=i1');
    expect(await screen.findByText('Was anyone injured?')).toBeTruthy();
    const submit = screen.getByRole('button', { name: /Submit claim/ });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.click(submit);
    expect(await screen.findByText(/Claim CLM-2026-000042 submitted/)).toBeTruthy();
    expect(submitted).toBe(true);
    expect(document.body.textContent).not.toMatch(/recommend|likely to be approved|needs more info/i);
  });
});

const CLAIM = {
  id: 'cl1',
  claimNumber: 'CLM-2026-000042',
  clientId: 'c1',
  policyId: 'p1',
  policyNumber: POLICY.policyNumber,
  coverageCode: 'COLL',
  coverageLimitMinor: 1_000_000,
  incidentDate: '2026-11-20',
  description: 'Rear-ended',
  claimedAmountMinor: 120_000,
  currency: 'USD',
  status: 'under_review',
  assessorId: 'admin-1',
  approvedAmountMinor: null,
  decisionReason: null,
  createdAt: '2026-11-22T10:00:00Z',
  evidence: [],
  notes: [],
  history: [],
};

const ASSESSMENT: ClaimAssessment = {
  claimId: 'cl1',
  claimNumber: 'CLM-2026-000042',
  clientId: 'c1',
  claimStatus: 'under_review',
  claimedAmountMinor: 120_000,
  currency: 'USD',
  status: 'completed',
  recommendation: 'approve',
  confidence: 0.82,
  suggestedAmountMinor: 110_000,
  summary: 'Documents support the repair.',
  assessedAt: '2026-11-22T10:05:00Z',
  requestedAt: '2026-11-22T10:00:00Z',
  adminDecision: null,
  followedAi: null,
  decidedBy: null,
  decidedAt: null,
  reasons: ['Estimate matches the claimed amount'],
  concerns: [],
  checks: [
    {
      key: 'name_match',
      label: 'Name on documents',
      result: 'pass',
      detail: 'Matches',
      clientVisible: false,
    },
  ],
  documents: [],
  history: { priorClaims: [], intake: null },
  model: 'gpt-5-nano',
  lastError: null,
};

describe('claim detail', () => {
  function serve(role: Role) {
    return mockFetch((url) => {
      if (url === '/api/v1/claims/cl1') return json(CLAIM);
      if (url === '/api/v1/policies/p1') return json(POLICY);
      if (url === '/api/v1/claims/cl1/assessment')
        return role === 'admin' ? json(ASSESSMENT) : json({ code: 'NOT_FOUND' }, 404);
      return json(emptyPage);
    });
  }

  it('[AC-CLM-15] admins see the AI recommendation and are warned when they decide against it', async () => {
    serve('admin');
    renderAt('/claims/cl1', 'admin');
    expect(await screen.findByText('Recommends: Approve')).toBeTruthy();
    expect(screen.getByText(/the decision is yours/)).toBeTruthy();
    await waitFor(() => expect(document.body.textContent).toContain('Collision (limit'));
    await waitFor(() => expect(screen.getByDisplayValue('1100.00')).toBeTruthy());
    expect(screen.queryByText(/going against the AI recommendation/)).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText(/^Decision/), 'reject');
    expect(screen.getByText(/going against the AI recommendation/)).toBeTruthy();
  });

  it('[AC-CLM-13] clients see the progress timeline but no assessment', async () => {
    const fetch = serve('client');
    renderAt('/claims/cl1', 'client');
    expect((await screen.findByRole('list', { name: 'Claim progress' })).textContent).toMatch(
      /Submitted.*In review.*Decision.*Paid/,
    );
    expect(screen.queryByText(/AI assessment/)).toBeNull();
    expect(screen.queryByText(/^Approved$/)).toBeNull();
    expect(fetch.mock.calls.some(([u]) => String(u).includes('/assessment'))).toBe(false);
  });
});

describe('FileDrop', () => {
  it('[AC-CLM-16] uploads several files and retries attaching while the upload is processed', async () => {
    const uploads: string[] = [];
    mockFetch((url, init) => {
      if (url === '/api/v1/documents' && init.method === 'POST') {
        const file = (init.body as FormData).get('file') as File;
        uploads.push(file.name);
        return json({ id: `doc-${uploads.length}` }, 201);
      }
      return json({}, 404);
    });
    let attempts = 0;
    const attach = vi.fn(async () => {
      attempts++;
      if (attempts === 1) throw new ApiError('not processed yet', 409);
    });
    const onAttached = vi.fn();
    render(
      <FileDrop
        fields={{ kind: 'claim_evidence' }}
        attach={attach}
        onAttached={onAttached}
        wait={async () => undefined}
      />,
    );
    const input = screen.getByLabelText('Choose files to upload');
    const files = [
      new File(['%PDF'], 'bill.pdf', { type: 'application/pdf' }),
      new File(['png'], 'photo.png', { type: 'image/png' }),
      new File(['x'], 'notes.txt', { type: 'text/plain' }),
    ];
    await userEvent.upload(input, files, { applyAccept: false });
    await waitFor(() => expect(onAttached).toHaveBeenCalledTimes(2));
    expect(uploads).toEqual(['bill.pdf', 'photo.png']);
    expect(attach).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/Only PDF, PNG or JPEG/)).toBeTruthy();
    expect(screen.getAllByText('Added')).toHaveLength(2);
  });
});
