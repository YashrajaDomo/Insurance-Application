// Policy Approval agent (AC-AGT-01..04) as a LangGraph state graph:
//
//   START -> gather -> run_checks -> review --(valid)--------------------> END
//                                  ^  |--(unusable, 1st time)--> review (stricter prompt)
//                                  |  '--(no model / error / unusable twice)--> rules_only -> END
//
// gather reads only this service's read models. The result is advisory; the admin decides in quote-policy.
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { Queryable } from '@insurance/service-kit';
import {
  POLICY_SYSTEM_PROMPT,
  buildPolicyPrompt,
  guardPolicyAnswer,
  policyAnswerSchema,
  rulesOnlyReview,
  runPolicyChecks,
  type Check,
  type PolicyReviewInput,
  type ReviewResult,
} from '../domain/policy-review.js';
import { askJson } from './json-step.js';

const last = <T>(def: () => T) => Annotation<T>({ reducer: (_a, b) => b, default: def });

export const PolicyReviewState = Annotation.Root({
  policyId: Annotation<string>,
  input: last<PolicyReviewInput | undefined>(() => undefined),
  checks: last<Check[]>(() => []),
  tries: last<number>(() => 0),
  problem: last<string | undefined>(() => undefined),
  aiError: last<{ message: string; transient: boolean } | undefined>(() => undefined),
  result: last<ReviewResult | undefined>(() => undefined),
  mode: last<'ai' | 'rules' | undefined>(() => undefined),
});
type S = typeof PolicyReviewState.State;

const MAX_TRIES = 2;

async function one<T>(db: Queryable, sql: string, params: unknown[]): Promise<T | undefined> {
  return (await db.query<T>(sql, params))[0];
}
const n = (v: unknown) => Number(v ?? 0);

export async function loadPolicyReviewInput(
  db: Queryable,
  policyId: string,
): Promise<PolicyReviewInput | undefined> {
  const p = await one<{
    client_id: string;
    product_id: string | null;
    policy_number: string;
    product_name: string;
    product_line: string | null;
    premium_minor: string | number | null;
    currency: string | null;
    underwriting_flags: string[];
  }>(db, 'SELECT * FROM policies WHERE policy_id = $1', [policyId]);
  if (!p) return undefined;
  const product = p.product_id
    ? await one<{ base_premium_minor: string; status: string; term_months: number; line: string }>(
        db,
        'SELECT base_premium_minor, status, term_months, line FROM products WHERE product_id = $1',
        [p.product_id],
      )
    : undefined;
  const client = await one<{ profile_complete: boolean }>(
    db,
    'SELECT profile_complete FROM clients WHERE client_id = $1',
    [p.client_id],
  );
  const account = await one<{ status: string }>(db, 'SELECT status FROM account_status WHERE user_id = $1', [
    p.client_id,
  ]);
  const others = await db.query<{ product_name: string; status: string; product_id: string | null }>(
    `SELECT product_name, status, product_id FROM policies
     WHERE client_id = $1 AND policy_id <> $2 AND status IN ('under_review', 'approved', 'active')`,
    [p.client_id, policyId],
  );
  const h = (await one<Record<string, unknown>>(
    db,
    `SELECT
       (SELECT count(*) FROM policies WHERE client_id = $1 AND cancellation_reason = 'NON_PAYMENT') AS cancelled_np,
       (SELECT count(*) FROM policies WHERE client_id = $1 AND status = 'active') AS active,
       (SELECT count(*) FROM payments WHERE client_id = $1 AND status = 'failed' AND occurred_at > now() - interval '90 days') AS failed90,
       (SELECT count(*) FROM claims WHERE client_id = $1 AND submitted_at > now() - interval '365 days') AS claims12,
       (SELECT count(*) FROM claims WHERE client_id = $1 AND status = 'rejected' AND submitted_at > now() - interval '365 days') AS rejected12,
       (SELECT count(*) FROM claims WHERE client_id = $1 AND status = 'paid' AND submitted_at > now() - interval '365 days') AS paid12,
       (SELECT count(*) FROM invoices WHERE client_id = $1 AND status = 'open' AND due_date < CURRENT_DATE) AS overdue`,
    [p.client_id],
  ))!;
  return {
    policy: {
      policyNumber: p.policy_number,
      productName: p.product_name,
      productLine: p.product_line ?? product?.line ?? null,
      premiumMinor: p.premium_minor === null ? null : Number(p.premium_minor),
      currency: p.currency,
      underwritingFlags: Array.isArray(p.underwriting_flags) ? p.underwriting_flags : [],
    },
    product: product
      ? {
          basePremiumMinor: Number(product.base_premium_minor),
          status: product.status,
          termMonths: product.term_months,
        }
      : null,
    client: {
      profileComplete: client?.profile_complete ?? false,
      accountStatus: account?.status ?? 'active',
    },
    history: {
      otherOpenPolicies: others.map((o) => ({ productName: o.product_name, status: o.status })),
      sameProductOpen: others.filter((o) => p.product_id && o.product_id === p.product_id).length,
      cancelledForNonPayment: n(h['cancelled_np']),
      activePolicies: n(h['active']),
      failedPayments90d: n(h['failed90']),
      claims12m: n(h['claims12']),
      rejectedClaims12m: n(h['rejected12']),
      paidClaims12m: n(h['paid12']),
      overdueInvoices: n(h['overdue']),
    },
  };
}

export function buildPolicyApprovalGraph(deps: { db: Queryable; model?: BaseChatModel | undefined }) {
  const gather = async (s: S): Promise<Partial<S>> => ({
    input: await loadPolicyReviewInput(deps.db, s.policyId),
  });

  const checks = async (s: S): Promise<Partial<S>> => ({ checks: runPolicyChecks(s.input!) });

  const review = async (s: S): Promise<Partial<S>> => {
    if (!deps.model) return { aiError: { message: 'No AI model is configured.', transient: false } };
    const step = await askJson(
      deps.model,
      POLICY_SYSTEM_PROMPT,
      buildPolicyPrompt(s.input!, s.checks, s.tries > 0),
      policyAnswerSchema,
    );
    if (step.kind === 'error')
      return { aiError: { message: step.message, transient: step.transient }, tries: s.tries + 1 };
    if (step.kind === 'invalid') return { problem: step.problem, tries: s.tries + 1 };
    const guarded = guardPolicyAnswer(step.value, s.checks);
    if (!guarded.ok) return { problem: guarded.problem, tries: s.tries + 1 };
    return { result: guarded.result, mode: 'ai', problem: undefined };
  };

  const rulesOnly = async (s: S): Promise<Partial<S>> => {
    const why = s.aiError?.message ?? (s.problem ? 'the AI answer could not be used' : 'no AI answer');
    return { result: rulesOnlyReview(s.checks, why.replace(/\.$/, '').toLowerCase()), mode: 'rules' };
  };

  return new StateGraph(PolicyReviewState)
    .addNode('gather', gather)
    .addNode('run_checks', checks)
    .addNode('review', review)
    .addNode('rules_only', rulesOnly)
    .addEdge(START, 'gather')
    .addConditionalEdges('gather', (s) => (s.input ? 'run_checks' : END), ['run_checks', END])
    .addEdge('run_checks', 'review')
    .addConditionalEdges(
      'review',
      (s) => {
        if (s.result) return END;
        if (s.aiError) return 'rules_only';
        return s.tries < MAX_TRIES ? 'review' : 'rules_only';
      },
      ['review', 'rules_only', END],
    )
    .addEdge('rules_only', END)
    .compile();
}

export type PolicyApprovalGraph = ReturnType<typeof buildPolicyApprovalGraph>;
