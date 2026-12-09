// Basic mode of the Account Assistant (AC-AGT-11): used when no AI model is configured or it is unavailable.
// It recognises the common questions with simple patterns, calls the SAME scoped lookups as the AI tools, and
// formats the answer as plain text. Narrow on purpose: when unsure it lists what it can help with.
import type { AssistantData } from './assistant-data.js';

export type Intent =
  | { kind: 'claim'; number: string }
  | { kind: 'policy'; number: string }
  | { kind: 'claims' | 'policies' | 'invoices' | 'payments' | 'clients'; status?: string }
  | { kind: 'products'; line?: string }
  | { kind: 'help' };

const LINES = ['auto', 'home', 'travel', 'life', 'health'];

/** Pure: question -> what to look up. */
export function detectIntent(q: string): Intent {
  const t = q.toLowerCase();
  const claimNo = /\bCLM-\d{4}-\d{1,8}\b/i.exec(q);
  if (claimNo) return { kind: 'claim', number: claimNo[0].toUpperCase() };
  const policyNo = /\bPOL-\d{4}-\d{1,8}\b/i.exec(q);
  if (policyNo) return { kind: 'policy', number: policyNo[0].toUpperCase() };

  if (
    /\b(product|products|plans?|options|buy|offer|sell|quote|cover for|covers?)\b/.test(t) &&
    !/\bmy (polic|cover)/.test(t)
  ) {
    const line = LINES.find((l) => t.includes(l) || (l === 'auto' && /\b(car|vehicle|motor)\b/.test(t)));
    return { kind: 'products', ...(line ? { line } : {}) };
  }
  if (/\bclaims?\b/.test(t)) {
    const status = /\b(open|pending|in progress)\b/.test(t)
      ? undefined
      : (['submitted', 'under_review', 'approved', 'rejected', 'paid'].find((s) =>
          t.includes(s.replace('_', ' ')),
        ) ?? undefined);
    return { kind: 'claims', ...(status ? { status } : {}) };
  }
  if (/\b(invoices?|bills?|unpaid|overdue|due|owe)\b/.test(t))
    return { kind: 'invoices', ...(/\bpaid\b/.test(t) && !/\bunpaid\b/.test(t) ? { status: 'paid' } : {}) };
  if (/\b(payments?|paid|payouts?|refunds?|charged)\b/.test(t)) return { kind: 'payments' };
  if (/\b(polic(y|ies)|cover(age)?|insured|renewal|expire)\b/.test(t)) {
    const status = /\bactive\b/.test(t) ? 'active' : /\bexpired\b/.test(t) ? 'expired' : undefined;
    return { kind: 'policies', ...(status ? { status } : {}) };
  }
  if (/\b(clients?|customers?|portfolio)\b/.test(t)) return { kind: 'clients' };
  return { kind: 'help' };
}

const pretty = (s: unknown) => String(s ?? '').replace(/_/g, ' ');
const who = (r: Record<string, unknown>) => (r['client_name'] ? ` — ${r['client_name']}` : '');

export async function basicAnswer(data: AssistantData, question: string): Promise<string> {
  const intent = detectIntent(question);
  switch (intent.kind) {
    case 'claim': {
      const r = await data.getClaim({ claimNumber: intent.number });
      if (!r.found) return r.message!;
      const c = r.claim as Record<string, unknown>;
      return [
        `Claim ${c['claimNumber']} is **${pretty(c['status'])}**.`,
        `Claimed: ${c['claimed']}${c['approved'] ? ` · Approved: ${c['approved']}` : ''} · Incident: ${c['incidentDate']}`,
        c['reason'] ? `Reason: ${c['reason']}` : '',
        c['whatHappensNext'] ? `Next: ${c['whatHappensNext']}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    }
    case 'policy': {
      const r = await data.getPolicy({ policyNumber: intent.number });
      if (!r.found) return r.message!;
      const p = r.policy as Record<string, unknown>;
      const cov = (p['coverages'] as Record<string, unknown>[]) ?? [];
      return [
        `Policy ${p['policyNumber']} (${p['product']}) is **${pretty(p['status'])}**.`,
        `Premium: ${p['premium'] ?? '—'}${p['startDate'] ? ` · ${p['startDate']} to ${p['endDate']}` : ''}`,
        ...cov.map((c) => `- ${c['name']}: limit ${c['limit']}, deductible ${c['deductible']}`),
      ].join('\n');
    }
    case 'claims': {
      const r = await data.listClaims({ status: intent.status });
      const xs = r.claims as Record<string, unknown>[];
      if (!xs.length) return r.note ?? 'No claims found.';
      return [
        `${xs.length} claim(s):`,
        ...xs.map(
          (c) =>
            `- ${c['claimNumber']}: **${pretty(c['status'])}**, claimed ${c['claimed']} (${c['submitted']})${who(c)}`,
        ),
      ].join('\n');
    }
    case 'policies': {
      const r = await data.listPolicies({ status: intent.status });
      const xs = r.policies as Record<string, unknown>[];
      if (!xs.length) return r.note ?? 'No policies found.';
      return [
        `${xs.length} policy(ies):`,
        ...xs.map(
          (p) =>
            `- ${p['policyNumber']} ${p['product']}: **${pretty(p['status'])}**${p['endDate'] ? `, until ${p['endDate']}` : ''}${who(p)}`,
        ),
      ].join('\n');
    }
    case 'invoices': {
      const r = await data.listInvoices({ status: intent.status });
      const xs = r.invoices as Record<string, unknown>[];
      if (!xs.length) return r.note ?? 'No invoices found.';
      const lines = xs.map(
        (i) =>
          `- ${i['invoiceNumber']} (${i['policyNumber'] ?? 'policy'}): **${pretty(i['status'])}**, ${i['amount']}, due ${i['dueDate']}` +
          `${i['lastPaymentFailure'] ? ` — last payment failed (${pretty(i['lastPaymentFailure'])})` : ''}${who(i)}`,
      );
      const unpaid = xs.filter((i) => i['status'] === 'open' || i['status'] === 'overdue').length;
      return [
        `${xs.length} invoice(s), ${unpaid} unpaid:`,
        ...lines,
        unpaid ? 'You can pay open invoices on the Billing page.' : '',
      ]
        .filter(Boolean)
        .join('\n');
    }
    case 'payments': {
      const r = await data.listPayments({});
      const xs = r.payments as Record<string, unknown>[];
      if (!xs.length) return r.note ?? 'No payments found.';
      return [
        `${xs.length} payment(s):`,
        ...xs.map(
          (p) =>
            `- ${p['date']} ${p['kind']}: **${p['status']}**, ${p['amount']}${p['failureCode'] ? ` (${pretty(p['failureCode'])})` : ''}${who(p)}`,
        ),
      ].join('\n');
    }
    case 'products': {
      const r = await data.listProducts({ line: intent.line });
      if (!r.products.length) return 'No products are on sale for that right now.';
      return [
        'Products on sale:',
        ...r.products.map(
          (p) =>
            `- **${p.name}** (${p.line}) from ${p.fromPrice} for ${p.termMonths} months — covers ${p.coverages.join(', ')}`,
        ),
        'Get a price on the Quotes page.',
      ].join('\n');
    }
    case 'clients': {
      const r = await data.listClients();
      if (!r.clients.length) return r.note ?? 'No clients found.';
      return [
        `${r.clients.length} client(s):`,
        ...r.clients.map(
          (c) =>
            `- ${c.name}: ${c.activePolicies} active policy(ies), ${c.openClaims} open claim(s), ${c.openInvoices} open invoice(s)`,
        ),
      ].join('\n');
    }
    default:
      return [
        'I can look up:',
        '- your policies, or one policy by number (e.g. POL-2026-000001)',
        '- your claims, or one claim by number (e.g. CLM-2026-000001)',
        '- unpaid invoices and payments',
        '- products on sale',
        data.principal.role === 'client' ? '' : '- your clients',
      ]
        .filter(Boolean)
        .join('\n');
  }
}
