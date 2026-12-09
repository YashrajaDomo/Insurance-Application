// What the Account Assistant may look up (AC-AGT-09..12). Every query goes through AccessPolicy.scope, so a
// client sees only their own records, an agent only their assigned clients', an admin everyone's — the model
// can ask for anything, but it only ever receives what the signed-in user is allowed to see.
// AI recommendations (policy reviews, fraud checks) are deliberately NOT reachable from here.
import { AccessPolicy, type Principal, type Queryable } from '@insurance/service-kit';

export const LIMIT = 20;

export interface RecordRef {
  type: 'policy' | 'claim' | 'invoice' | 'payment' | 'product' | 'client';
  id: string;
  label: string;
  status?: string;
}

const money = (minor: unknown, currency: unknown) =>
  minor === null || minor === undefined
    ? null
    : `${(Number(minor) / 100).toFixed(2)} ${String(currency ?? '')}`.trim();
const day = (v: unknown) =>
  v === null || v === undefined ? null : (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);

export class AssistantData {
  private readonly access: AccessPolicy;
  /** Records the answer was based on, for the "sources" cards in the UI. */
  readonly records = new Map<string, RecordRef>();
  readonly toolsUsed: string[] = [];

  constructor(
    private readonly db: Queryable,
    readonly principal: Principal,
  ) {
    this.access = new AccessPolicy(db);
  }

  private note(tool: string, refs: RecordRef[]) {
    this.toolsUsed.push(tool);
    for (const r of refs.slice(0, 10)) this.records.set(`${r.type}:${r.id}`, r);
  }

  /**
   * Narrows to one accessible client by name or email fragment (agents/admins). Clients are always themselves.
   * Returns undefined when nothing matches; never reveals clients outside the caller's scope.
   */
  private async clientFilter(
    client: string | undefined,
    params: unknown[],
    column: string,
  ): Promise<string | 'none'> {
    const scope = this.access.scope(this.principal, column, params);
    if (this.principal.role === 'client' || !client?.trim()) return scope;
    const p2: unknown[] = [`%${client.trim().toLowerCase()}%`];
    const s2 = this.access.scope(this.principal, 'client_id', p2);
    const ids = await this.db.query<{ client_id: string }>(
      `SELECT client_id FROM clients WHERE (lower(full_name) LIKE $1 OR lower(email) LIKE $1) AND ${s2} LIMIT 5`,
      p2,
    );
    if (!ids.length) return 'none';
    params.push(ids.map((r) => r.client_id));
    return `${scope} AND ${column} = ANY($${params.length}::text[])`;
  }

  private withName(rows: Record<string, unknown>[]) {
    // Clients don't need their own name on every row; agents and admins do.
    return this.principal.role === 'client' ? rows.map(({ client_name: _n, ...r }) => r) : rows;
  }

  async listPolicies(a: { status?: string | undefined; client?: string | undefined }) {
    const params: unknown[] = [];
    const where = await this.clientFilter(a.client, params, 'p.client_id');
    if (where === 'none') return { policies: [], note: 'No matching client among those you can see.' };
    let sql = `SELECT p.policy_id, p.policy_number, p.product_name, p.product_line, p.status, p.premium_minor, p.currency,
                 p.effective_date, p.expiry_date, c.full_name AS client_name
               FROM policies p LEFT JOIN clients c ON c.client_id = p.client_id WHERE ${where}`;
    if (a.status) {
      params.push(a.status);
      sql += ` AND p.status = $${params.length}`;
    }
    const rows = await this.db.query<Record<string, unknown>>(
      `${sql} ORDER BY p.updated_at DESC LIMIT ${LIMIT}`,
      params,
    );
    const policies = rows.map((r) => ({
      policyNumber: r['policy_number'],
      product: r['product_name'],
      line: r['product_line'],
      status: r['status'],
      premium: money(r['premium_minor'], r['currency']),
      startDate: day(r['effective_date']),
      endDate: day(r['expiry_date']),
      client_name: r['client_name'],
    }));
    this.note(
      'list_policies',
      rows.map((r) => ({
        type: 'policy',
        id: String(r['policy_id']),
        label: `${r['policy_number']} · ${r['product_name']}`,
        status: String(r['status']),
      })),
    );
    return { policies: this.withName(policies), count: policies.length };
  }

  async getPolicy(a: { policyNumber: string }) {
    const params: unknown[] = [a.policyNumber.trim().toUpperCase()];
    const scope = this.access.scope(this.principal, 'p.client_id', params);
    const r = (
      await this.db.query<Record<string, unknown>>(
        `SELECT p.*, c.full_name AS client_name FROM policies p LEFT JOIN clients c ON c.client_id = p.client_id
         WHERE upper(p.policy_number) = $1 AND ${scope}`,
        params,
      )
    )[0];
    this.toolsUsed.push('get_policy');
    if (!r) return { found: false, message: 'No policy with that number among the policies you can see.' };
    this.note('get_policy', [
      {
        type: 'policy',
        id: String(r['policy_id']),
        label: String(r['policy_number']),
        status: String(r['status']),
      },
    ]);
    const coverages = (Array.isArray(r['coverages']) ? r['coverages'] : []) as Record<string, unknown>[];
    const [policy] = this.withName([
      {
        policyNumber: r['policy_number'],
        product: r['product_name'],
        line: r['product_line'],
        status: r['status'],
        premium: money(r['premium_minor'], r['currency']),
        startDate: day(r['effective_date']),
        endDate: day(r['expiry_date']),
        cancellationReason: r['cancellation_reason'],
        coverages: coverages.map((c) => ({
          name: c['name'],
          limit: money(c['limitMinor'], r['currency']),
          deductible: money(c['deductibleMinor'], r['currency']),
        })),
        client_name: r['client_name'],
      },
    ]);
    return { found: true, policy };
  }

  async listClaims(a: { status?: string | undefined; client?: string | undefined }) {
    const params: unknown[] = [];
    const where = await this.clientFilter(a.client, params, 'cl.client_id');
    if (where === 'none') return { claims: [], note: 'No matching client among those you can see.' };
    let sql = `SELECT cl.claim_id, cl.claim_number, cl.policy_number, cl.status, cl.claimed_amount_minor, cl.approved_amount_minor,
                 cl.currency, cl.incident_date, cl.submitted_at, c.full_name AS client_name
               FROM claims cl LEFT JOIN clients c ON c.client_id = cl.client_id WHERE ${where}`;
    if (a.status) {
      params.push(a.status);
      sql += ` AND cl.status = $${params.length}`;
    }
    const rows = await this.db.query<Record<string, unknown>>(
      `${sql} ORDER BY cl.submitted_at DESC LIMIT ${LIMIT}`,
      params,
    );
    const claims = rows.map((r) => ({
      claimNumber: r['claim_number'],
      policyNumber: r['policy_number'],
      status: r['status'],
      claimed: money(r['claimed_amount_minor'], r['currency']),
      approved: money(r['approved_amount_minor'], r['currency']),
      incidentDate: day(r['incident_date']),
      submitted: day(r['submitted_at']),
      client_name: r['client_name'],
    }));
    this.note(
      'list_claims',
      rows.map((r) => ({
        type: 'claim',
        id: String(r['claim_id']),
        label: String(r['claim_number']),
        status: String(r['status']),
      })),
    );
    return { claims: this.withName(claims), count: claims.length };
  }

  async getClaim(a: { claimNumber: string }) {
    const params: unknown[] = [a.claimNumber.trim().toUpperCase()];
    const scope = this.access.scope(this.principal, 'cl.client_id', params);
    const r = (
      await this.db.query<Record<string, unknown>>(
        `SELECT cl.*, c.full_name AS client_name FROM claims cl LEFT JOIN clients c ON c.client_id = cl.client_id
         WHERE upper(cl.claim_number) = $1 AND ${scope}`,
        params,
      )
    )[0];
    this.toolsUsed.push('get_claim');
    if (!r) return { found: false, message: 'No claim with that number among the claims you can see.' };
    this.note('get_claim', [
      {
        type: 'claim',
        id: String(r['claim_id']),
        label: String(r['claim_number']),
        status: String(r['status']),
      },
    ]);
    const next: Record<string, string> = {
      submitted: 'An admin will assign an assessor and start the review.',
      under_review: 'An assessor is reviewing the claim; an admin will approve or reject it.',
      approved: 'The payout is being sent.',
      paid: 'The payout has been sent.',
      rejected: 'The claim was rejected; the reason is shown on the claim.',
    };
    const [claim] = this.withName([
      {
        claimNumber: r['claim_number'],
        policyNumber: r['policy_number'],
        coverage: r['coverage_code'],
        status: r['status'],
        whatHappensNext: next[String(r['status'])] ?? null,
        claimed: money(r['claimed_amount_minor'], r['currency']),
        approved: money(r['approved_amount_minor'], r['currency']),
        incidentDate: day(r['incident_date']),
        submitted: day(r['submitted_at']),
        reason: r['reason'],
        client_name: r['client_name'],
      },
    ]);
    return { found: true, claim };
  }

  async listInvoices(a: { status?: string | undefined; client?: string | undefined }) {
    const params: unknown[] = [];
    const where = await this.clientFilter(a.client, params, 'i.client_id');
    if (where === 'none') return { invoices: [], note: 'No matching client among those you can see.' };
    let sql = `SELECT i.invoice_id, i.invoice_number, i.status, i.amount_minor, i.currency, i.due_date, i.paid_at,
                 p.policy_number, c.full_name AS client_name,
                 (SELECT failure_code FROM payments pm WHERE pm.invoice_id = i.invoice_id AND pm.status = 'failed'
                  ORDER BY occurred_at DESC LIMIT 1) AS last_failure
               FROM invoices i LEFT JOIN policies p ON p.policy_id = i.policy_id
               LEFT JOIN clients c ON c.client_id = i.client_id WHERE ${where}`;
    if (a.status) {
      params.push(a.status);
      sql += ` AND i.status = $${params.length}`;
    }
    const rows = await this.db.query<Record<string, unknown>>(
      `${sql} ORDER BY i.issued_at DESC LIMIT ${LIMIT}`,
      params,
    );
    const today = new Date().toISOString().slice(0, 10);
    const invoices = rows.map((r) => ({
      invoiceNumber: r['invoice_number'],
      policyNumber: r['policy_number'],
      status: r['status'] === 'open' && (day(r['due_date']) ?? '9999') < today ? 'overdue' : r['status'],
      amount: money(r['amount_minor'], r['currency']),
      dueDate: day(r['due_date']),
      paidOn: day(r['paid_at']),
      lastPaymentFailure: r['last_failure'],
      client_name: r['client_name'],
    }));
    this.note(
      'list_invoices',
      rows.map((r) => ({
        type: 'invoice',
        id: String(r['invoice_id']),
        label: String(r['invoice_number']),
        status: String(r['status']),
      })),
    );
    return { invoices: this.withName(invoices), count: invoices.length };
  }

  async listPayments(a: { client?: string | undefined }) {
    const params: unknown[] = [];
    const where = await this.clientFilter(a.client, params, 'pm.client_id');
    if (where === 'none') return { payments: [], note: 'No matching client among those you can see.' };
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT pm.payment_id, pm.kind, pm.status, pm.amount_minor, pm.currency, pm.failure_code, pm.occurred_at,
         c.full_name AS client_name
       FROM payments pm LEFT JOIN clients c ON c.client_id = pm.client_id WHERE ${where}
       ORDER BY pm.occurred_at DESC LIMIT ${LIMIT}`,
      params,
    );
    const payments = rows.map((r) => ({
      kind: r['kind'] === 'claim_payout' ? 'claim payout' : 'premium payment',
      status: r['status'],
      amount: money(r['amount_minor'], r['currency']),
      date: day(r['occurred_at']),
      failureCode: r['failure_code'],
      client_name: r['client_name'],
    }));
    this.note(
      'list_payments',
      rows.map((r) => ({
        type: 'payment',
        id: String(r['payment_id']),
        label: `${money(r['amount_minor'], r['currency'])} ${r['kind'] === 'claim_payout' ? 'payout' : 'payment'}`,
        status: String(r['status']),
      })),
    );
    return { payments: this.withName(payments), count: payments.length };
  }

  async listProducts(a: { line?: string | undefined }) {
    const params: unknown[] = [];
    let sql = `SELECT product_id, name, description, line, base_premium_minor, currency, term_months, coverages
               FROM products WHERE status = 'active'`;
    if (a.line) {
      params.push(a.line);
      sql += ` AND line = $1`;
    }
    const rows = await this.db.query<Record<string, unknown>>(`${sql} ORDER BY name LIMIT ${LIMIT}`, params);
    const products = rows.map((r) => ({
      name: r['name'],
      line: r['line'],
      description: String(r['description'] ?? '').slice(0, 300),
      fromPrice: money(r['base_premium_minor'], r['currency']),
      termMonths: r['term_months'],
      coverages: ((Array.isArray(r['coverages']) ? r['coverages'] : []) as Record<string, unknown>[]).map(
        (c) => c['name'],
      ),
    }));
    this.note(
      'list_products',
      rows.map((r) => ({ type: 'product', id: String(r['product_id']), label: String(r['name']) })),
    );
    return { products, count: products.length };
  }

  async listClients() {
    if (this.principal.role === 'client')
      return { clients: [], note: 'Only agents and admins have clients.' };
    const params: unknown[] = [];
    const scope = this.access.scope(this.principal, 'c.client_id', params);
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT c.client_id, c.full_name, c.email,
         (SELECT count(*) FROM policies p WHERE p.client_id = c.client_id AND p.status = 'active') AS active_policies,
         (SELECT count(*) FROM claims cl WHERE cl.client_id = c.client_id AND cl.status IN ('submitted','under_review')) AS open_claims,
         (SELECT count(*) FROM invoices i WHERE i.client_id = c.client_id AND i.status = 'open') AS open_invoices
       FROM clients c WHERE ${scope} ORDER BY c.full_name LIMIT ${LIMIT}`,
      params,
    );
    this.note(
      'list_clients',
      rows.map((r) => ({ type: 'client', id: String(r['client_id']), label: String(r['full_name']) })),
    );
    return {
      clients: rows.map((r) => ({
        name: r['full_name'],
        email: r['email'],
        activePolicies: Number(r['active_policies']),
        openClaims: Number(r['open_claims']),
        openInvoices: Number(r['open_invoices']),
      })),
      count: rows.length,
    };
  }
}
