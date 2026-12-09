// Fraud Check agent (AC-AGT-05..08) as a LangGraph state graph:
//
//   START -> gather -> find_signals -> explain --(valid)--------------------> END
//                                   ^  |--(unusable, 1st time)--> explain (stricter prompt)
//                                   |  '--(no model / error / unusable twice)--> rules_only -> END
//
// The rules set the score and the minimum risk level; the model explains and may only raise the level.
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { Queryable } from '@insurance/service-kit';
import {
  FRAUD_SYSTEM_PROMPT,
  buildFraudPrompt,
  fraudAnswerSchema,
  fraudSignals,
  guardFraudAnswer,
  rulesOnlyFraud,
  type FraudDoc,
  type FraudInput,
  type FraudResult,
  type Signal,
} from '../domain/fraud.js';
import { askJson } from './json-step.js';

const last = <T>(def: () => T) => Annotation<T>({ reducer: (_a, b) => b, default: def });

export const FraudState = Annotation.Root({
  claimId: Annotation<string>,
  input: last<FraudInput | undefined>(() => undefined),
  signals: last<Signal[]>(() => []),
  tries: last<number>(() => 0),
  problem: last<string | undefined>(() => undefined),
  aiError: last<{ message: string; transient: boolean } | undefined>(() => undefined),
  result: last<FraudResult | undefined>(() => undefined),
  mode: last<'ai' | 'rules' | undefined>(() => undefined),
});
type S = typeof FraudState.State;

const MAX_TRIES = 2;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));
const isoDate = (v: unknown) => (v === null || v === undefined ? null : iso(v).slice(0, 10));

export async function loadFraudInput(db: Queryable, claimId: string): Promise<FraudInput | undefined> {
  const c = (
    await db.query<{
      client_id: string;
      claim_number: string;
      policy_id: string;
      intake_id: string | null;
      coverage_code: string;
      incident_date: unknown;
      claimed_amount_minor: string | number;
      currency: string;
      submitted_at: unknown;
    }>('SELECT * FROM claims WHERE claim_id = $1', [claimId])
  )[0];
  if (!c) return undefined;
  const pol = (
    await db.query<{
      effective_date: unknown;
      coverages: { code: string; limitMinor?: number }[];
      product_line: string | null;
    }>('SELECT effective_date, coverages, product_line FROM policies WHERE policy_id = $1', [c.policy_id])
  )[0];
  const client = (
    await db.query<{ full_name: string }>('SELECT full_name FROM clients WHERE client_id = $1', [c.client_id])
  )[0];
  const related = [claimId, c.intake_id].filter((x): x is string => !!x);
  const docs = await db.query<{
    document_id: string;
    file_name: string;
    sha256: string | null;
    analysis_status: string | null;
    document_type: string | null;
    facts: FraudDoc['facts'];
    embedded_instructions: boolean;
  }>(
    `SELECT document_id, file_name, sha256, analysis_status, document_type, facts, embedded_instructions
     FROM claim_documents WHERE owner_client_id = $1 AND related_id = ANY($2::text[]) AND document_type IS DISTINCT FROM 'id_document'
     ORDER BY uploaded_at`,
    [c.client_id, related],
  );
  const shas = docs.map((d) => d.sha256).filter((x): x is string => !!x);
  const dup = (
    await db.query<{ other_clients: string; other_claims: string }>(
      `SELECT
         (SELECT count(DISTINCT owner_client_id) FROM claim_documents WHERE sha256 = ANY($1::text[]) AND owner_client_id <> $2) AS other_clients,
         (SELECT count(*) FROM claim_documents WHERE sha256 = ANY($1::text[]) AND owner_client_id = $2
            AND (related_id IS NULL OR NOT (related_id = ANY($3::text[])))) AS other_claims`,
      [shas, c.client_id, related],
    )
  )[0]!;
  const hist = (
    await db.query<{ claims: string; rejected: string }>(
      `SELECT count(*) AS claims, count(*) FILTER (WHERE status = 'rejected') AS rejected FROM claims
       WHERE client_id = $1 AND claim_id <> $2 AND submitted_at > now() - interval '365 days'`,
      [c.client_id, claimId],
    )
  )[0]!;
  const coverage = pol?.coverages?.find((x) => x.code === c.coverage_code);
  return {
    claim: {
      claimNumber: c.claim_number,
      coverageCode: c.coverage_code,
      incidentDate: isoDate(c.incident_date)!,
      claimedAmountMinor: Number(c.claimed_amount_minor),
      currency: c.currency,
      submittedAt: iso(c.submitted_at),
    },
    policy: pol
      ? {
          effectiveDate: isoDate(pol.effective_date),
          coverageLimitMinor: typeof coverage?.limitMinor === 'number' ? coverage.limitMinor : null,
          productLine: pol.product_line,
        }
      : null,
    clientName: client?.full_name ?? '',
    documents: docs.map((d) => ({
      documentId: d.document_id,
      fileName: d.file_name,
      sha256: d.sha256,
      analysisStatus: d.analysis_status,
      documentType: d.document_type,
      facts: d.facts ?? {},
      embeddedInstructions: d.embedded_instructions,
    })),
    duplicates: {
      otherClients: Number(dup.other_clients),
      otherClaims: shas.length ? Number(dup.other_claims) : 0,
    },
    history: { claims12m: Number(hist.claims), rejectedClaims12m: Number(hist.rejected) },
  };
}

export function buildFraudCheckGraph(deps: { db: Queryable; model?: BaseChatModel | undefined }) {
  const gather = async (s: S): Promise<Partial<S>> => ({ input: await loadFraudInput(deps.db, s.claimId) });

  const signals = async (s: S): Promise<Partial<S>> => ({ signals: fraudSignals(s.input!) });

  const explain = async (s: S): Promise<Partial<S>> => {
    if (!deps.model) return { aiError: { message: 'No AI model is configured.', transient: false } };
    const step = await askJson(
      deps.model,
      FRAUD_SYSTEM_PROMPT,
      buildFraudPrompt(s.input!, s.signals, s.tries > 0),
      fraudAnswerSchema,
    );
    if (step.kind === 'error')
      return { aiError: { message: step.message, transient: step.transient }, tries: s.tries + 1 };
    if (step.kind === 'invalid') return { problem: step.problem, tries: s.tries + 1 };
    const guarded = guardFraudAnswer(step.value, s.signals);
    if (!guarded.ok) return { problem: guarded.problem, tries: s.tries + 1 };
    return { result: guarded.result, mode: 'ai', problem: undefined };
  };

  const rulesOnly = async (s: S): Promise<Partial<S>> => {
    const why = s.aiError?.message ?? (s.problem ? 'the AI answer could not be used' : 'no AI answer');
    return { result: rulesOnlyFraud(s.signals, why.replace(/\.$/, '').toLowerCase()), mode: 'rules' };
  };

  return new StateGraph(FraudState)
    .addNode('gather', gather)
    .addNode('find_signals', signals)
    .addNode('explain', explain)
    .addNode('rules_only', rulesOnly)
    .addEdge(START, 'gather')
    .addConditionalEdges('gather', (s) => (s.input ? 'find_signals' : END), ['find_signals', END])
    .addEdge('find_signals', 'explain')
    .addConditionalEdges(
      'explain',
      (s) => {
        if (s.result) return END;
        if (s.aiError) return 'rules_only';
        return s.tries < MAX_TRIES ? 'explain' : 'rules_only';
      },
      ['explain', 'rules_only', END],
    )
    .addEdge('rules_only', END)
    .compile();
}

export type FraudCheckGraph = ReturnType<typeof buildFraudCheckGraph>;
