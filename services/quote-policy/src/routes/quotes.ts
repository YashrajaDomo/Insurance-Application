// Quote endpoints: create, list, get, update (recalculate), compare, calculation check, convert to policy.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AccessPolicy,
  AppError,
  enqueueEvent,
  idempotencyKey,
  listQuerySchema,
  makeEvent,
  parse,
  recordAudit,
  requestContext,
  requirePrincipal,
  runListQuery,
  withIdempotency,
  type Queryable,
  type Tx,
} from '@insurance/service-kit';
import { SERVICE, type QpRuntime } from '../config.js';
import {
  calculatePremium,
  canonicalJson,
  snapshotHash,
  type ProductSnapshot,
  type RatingInputs,
} from '../domain/premium.js';
import { assertQuoteActionable, formatPolicyNumber, QUOTE_STATUSES } from '../domain/quote-state.js';
import { quoteValidUntil, todayUtc } from '../domain/dates.js';
import { checkIfMatch, ensureClientAccess, iso, parseId } from './helpers.js';
import { addHistory, loadPolicyDetail } from './policies.js';

const inputsSchema = z.record(z.string().max(50), z.union([z.number(), z.string().max(100)]));
const coverageCodesSchema = z.array(z.string().min(1).max(32)).max(50);

const createBody = z
  .object({
    clientId: z.uuid().optional(),
    productId: z.uuid(),
    inputs: inputsSchema,
    coverageCodes: coverageCodesSchema.default([]),
  })
  .strict();

const patchBody = z
  .object({ inputs: inputsSchema.optional(), coverageCodes: coverageCodesSchema.optional() })
  .strict()
  .refine((b) => b.inputs !== undefined || b.coverageCodes !== undefined, {
    message: 'inputs or coverageCodes is required',
  });

const listQuery = listQuerySchema
  .extend({
    status: z.enum(QUOTE_STATUSES).optional(),
    productId: z.uuid().optional(),
    clientId: z.uuid().optional(),
  })
  .strict();

const compareQuery = z.object({ ids: z.string().max(200) }).strict();

// A `quoted` quote past its validUntil is reported as `expired`.
const STATUS_SQL = `CASE WHEN q.status = 'quoted' AND q.valid_until < (now() AT TIME ZONE 'UTC')::date THEN 'expired' ELSE q.status END`;
const FROM_SQL = 'quotes q LEFT JOIN customers c ON c.client_id = q.client_id';
const SELECT_SQL = `q.id, q.client_id, c.full_name AS client_name, q.product_id, q.product_code, q.product_name, q.pricing_version,
  q.engine_version, q.product_snapshot_hash, q.inputs, q.coverage_codes, q.coverages, q.breakdown, q.total_premium_minor,
  q.currency, q.status AS stored_status, ${STATUS_SQL} AS status, to_char(q.valid_until, 'YYYY-MM-DD') AS valid_until,
  q.created_by, q.policy_id, q.version, q.created_at, q.updated_at`;

interface QuoteRow {
  id: string;
  client_id: string;
  client_name: string | null;
  product_id: string;
  product_code: string;
  product_name: string;
  pricing_version: number;
  engine_version: string;
  product_snapshot_hash: string;
  inputs: RatingInputs;
  coverage_codes: string[];
  coverages: unknown[];
  breakdown: unknown[];
  total_premium_minor: number;
  currency: string;
  stored_status: 'quoted' | 'converted' | 'expired';
  status: string;
  valid_until: string;
  created_by: string;
  policy_id: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

function toQuote(r: QuoteRow) {
  return {
    id: r.id,
    clientId: r.client_id,
    clientName: r.client_name,
    productId: r.product_id,
    productCode: r.product_code,
    productName: r.product_name,
    pricingVersion: r.pricing_version,
    engineVersion: r.engine_version,
    productSnapshotHash: r.product_snapshot_hash,
    inputs: r.inputs,
    coverageCodes: r.coverage_codes,
    coverages: r.coverages,
    breakdown: r.breakdown,
    totalPremiumMinor: r.total_premium_minor,
    currency: r.currency,
    status: r.status,
    validUntil: r.valid_until,
    createdBy: r.created_by,
    policyId: r.policy_id,
    version: r.version,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

async function findQuote(q: Queryable, id: string, forUpdate = false): Promise<QuoteRow | undefined> {
  const rows = await q.query<QuoteRow>(
    `SELECT ${SELECT_SQL} FROM ${FROM_SQL} WHERE q.id = $1 ${forUpdate ? 'FOR UPDATE OF q' : ''}`,
    [id],
  );
  return rows[0];
}

/** Loads a quote the caller may see, else 404. Pass `audit` for mutations so denials are recorded. */
async function loadAccessibleQuote(
  db: Queryable,
  req: FastifyRequest,
  id: string,
  auditAction?: string,
): Promise<QuoteRow> {
  const row = await findQuote(db, id);
  if (!row) throw new AppError('NOT_FOUND', 'Quote not found');
  await ensureClientAccess(
    db,
    req,
    row.client_id,
    'Quote',
    auditAction ? { action: auditAction, resourceType: 'quote', resourceId: id } : undefined,
  );
  return row;
}

async function loadActiveProduct(q: Queryable, productId: string): Promise<ProductSnapshot> {
  const rows = await q.query<{ snapshot: ProductSnapshot }>(
    `SELECT snapshot FROM products WHERE product_id = $1 AND status = 'active'`,
    [productId],
  );
  if (!rows[0]) {
    throw new AppError('VALIDATION_FAILED', 'Product is not available for quoting', [
      { path: 'productId', message: 'must be an active product' },
    ]);
  }
  return rows[0].snapshot;
}

export function registerQuoteRoutes(app: FastifyInstance, runtime: QpRuntime) {
  const db = runtime.db;

  app.post('/v1/quotes', async (req, reply) => {
    const p = requirePrincipal(req);
    const body = parse(createBody, req.body);
    const clientId = body.clientId ?? (p.role === 'client' ? p.userId : undefined);
    if (!clientId) {
      throw new AppError('VALIDATION_FAILED', 'clientId is required', [
        { path: 'clientId', message: 'required for agents and admins' },
      ]);
    }
    await ensureClientAccess(db, req, clientId, 'Client', {
      action: 'quote.create',
      resourceType: 'quote',
      resourceId: null,
    });

    const create = async (tx: Tx) => {
      const product = await loadActiveProduct(tx, body.productId);
      const calc = calculatePremium(product, body.inputs, body.coverageCodes);
      const id = randomUUID();
      const validUntil = quoteValidUntil(todayUtc());
      await tx.query(
        `INSERT INTO quotes (id, client_id, product_id, product_code, product_name, pricing_version, engine_version, product_snapshot,
           product_snapshot_hash, inputs, coverage_codes, coverages, breakdown, total_premium_minor, currency, status, valid_until, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'quoted',$16,$17)`,
        [
          id,
          clientId,
          product.productId,
          product.code,
          product.name,
          calc.pricingVersion,
          calc.engineVersion,
          JSON.stringify(product),
          calc.productSnapshotHash,
          JSON.stringify(calc.inputs),
          JSON.stringify(calc.coverageCodes),
          JSON.stringify(calc.coverages),
          JSON.stringify(calc.breakdown),
          calc.totalPremiumMinor,
          calc.currency,
          validUntil,
          p.userId,
        ],
      );
      await recordAudit(tx, {
        actor: p,
        action: 'quote.create',
        resourceType: 'quote',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { clientId, productId: product.productId, totalPremiumMinor: calc.totalPremiumMinor },
      });
      await enqueueEvent(
        tx,
        makeEvent(
          {
            eventType: 'QuoteCreated',
            aggregateType: 'quote',
            aggregateId: id,
            aggregateVersion: 1,
            payload: {
              quoteId: id,
              clientId,
              productId: product.productId,
              productName: product.name,
              totalPremiumMinor: calc.totalPremiumMinor,
              currency: calc.currency,
              validUntil,
              pricingVersion: calc.pricingVersion,
              engineVersion: calc.engineVersion,
              createdBy: p.userId,
            },
          },
          requestContext(req, SERVICE),
        ),
      );
      const row = await findQuote(tx, id);
      return { status: 201, body: toQuote(row!) };
    };

    const key = idempotencyKey(req, false);
    if (key) {
      const res = await withIdempotency(db, p.userId, key, req.body, create);
      if (res.replayed) reply.header('Idempotent-Replayed', 'true');
      return reply.status(res.status).send(res.body);
    }
    const res = await db.tx(create);
    return reply.status(201).send(res.body);
  });

  app.get('/v1/quotes', async (req) => {
    const p = requirePrincipal(req);
    const q = parse(listQuery, req.query);
    const params: unknown[] = [];
    const where = [new AccessPolicy(db).scope(p, 'q.client_id::text', params)];
    if (q.status) {
      params.push(q.status);
      where.push(`${STATUS_SQL} = $${params.length}`);
    }
    if (q.productId) {
      params.push(q.productId);
      where.push(`q.product_id = $${params.length}`);
    }
    if (q.clientId) {
      params.push(q.clientId);
      where.push(`q.client_id = $${params.length}`);
    }
    const page = await runListQuery<QuoteRow>(db, {
      select: SELECT_SQL,
      from: FROM_SQL,
      where,
      params,
      sortable: {
        createdAt: 'q.created_at',
        totalPremiumMinor: 'q.total_premium_minor',
        validUntil: 'q.valid_until',
      },
      defaultSort: '-createdAt',
      idColumn: 'q.id',
      query: q,
    });
    return { data: page.data.map(toQuote), page: page.page };
  });

  // Registered before /v1/quotes/:id; Fastify prefers the static segment anyway.
  app.get('/v1/quotes/compare', async (req) => {
    requirePrincipal(req);
    const { ids: raw } = parse(compareQuery, req.query);
    const ids = raw.split(',').map((s) => s.trim());
    const idsCheck = z.array(z.uuid()).min(2).max(4).safeParse(ids);
    if (!idsCheck.success || new Set(ids).size !== ids.length) {
      throw new AppError('VALIDATION_FAILED', 'Invalid ids', [
        { path: 'ids', message: 'must be 2-4 distinct quote ids separated by commas' },
      ]);
    }
    const quotes = [];
    for (const id of ids) quotes.push(toQuote(await loadAccessibleQuote(db, req, id)));
    return { data: quotes };
  });

  app.get('/v1/quotes/:id', async (req) => {
    requirePrincipal(req);
    return toQuote(await loadAccessibleQuote(db, req, parseId(req)));
  });

  app.get('/v1/quotes/:id/calculation', async (req) => {
    requirePrincipal(req);
    const id = parseId(req);
    await loadAccessibleQuote(db, req, id);
    const rows = await db.query<{
      product_snapshot: ProductSnapshot;
      product_snapshot_hash: string;
      inputs: RatingInputs;
      coverage_codes: string[];
      breakdown: unknown[];
      total_premium_minor: number;
      engine_version: string;
      pricing_version: number;
    }>(
      `SELECT product_snapshot, product_snapshot_hash, inputs, coverage_codes, breakdown, total_premium_minor, engine_version, pricing_version
       FROM quotes WHERE id = $1`,
      [id],
    );
    const s = rows[0]!;
    let recomputedTotal: number | null = null;
    let breakdown: unknown[] = [];
    let reproducible = false;
    try {
      const calc = calculatePremium(s.product_snapshot, s.inputs, s.coverage_codes);
      recomputedTotal = calc.totalPremiumMinor;
      breakdown = calc.breakdown;
      reproducible =
        snapshotHash(s.product_snapshot) === s.product_snapshot_hash &&
        calc.totalPremiumMinor === s.total_premium_minor &&
        canonicalJson(calc.breakdown) === canonicalJson(s.breakdown);
    } catch (err) {
      req.log.warn({ quoteId: id, err: (err as Error).message }, 'stored quote no longer recalculates');
    }
    return {
      quoteId: id,
      reproducible,
      storedTotal: s.total_premium_minor,
      recomputedTotal,
      breakdown,
      engineVersion: s.engine_version,
      pricingVersion: s.pricing_version,
      productSnapshotHash: s.product_snapshot_hash,
    };
  });

  app.patch('/v1/quotes/:id', async (req) => {
    const p = requirePrincipal(req);
    const id = parseId(req);
    const body = parse(patchBody, req.body);
    await loadAccessibleQuote(db, req, id, 'quote.update');
    const row = await db.tx(async (tx) => {
      const current = (await findQuote(tx, id, true))!;
      checkIfMatch(req, current.version);
      assertQuoteActionable(current.stored_status, current.valid_until, todayUtc(), 'quoted');
      const product = await loadActiveProduct(tx, current.product_id);
      const calc = calculatePremium(
        product,
        body.inputs ?? current.inputs,
        body.coverageCodes ?? current.coverage_codes,
      );
      await tx.query(
        `UPDATE quotes SET product_code = $2, product_name = $3, pricing_version = $4, engine_version = $5, product_snapshot = $6,
           product_snapshot_hash = $7, inputs = $8, coverage_codes = $9, coverages = $10, breakdown = $11, total_premium_minor = $12,
           currency = $13, version = version + 1, updated_at = now()
         WHERE id = $1`,
        [
          id,
          product.code,
          product.name,
          calc.pricingVersion,
          calc.engineVersion,
          JSON.stringify(product),
          calc.productSnapshotHash,
          JSON.stringify(calc.inputs),
          JSON.stringify(calc.coverageCodes),
          JSON.stringify(calc.coverages),
          JSON.stringify(calc.breakdown),
          calc.totalPremiumMinor,
          calc.currency,
        ],
      );
      await recordAudit(tx, {
        actor: p,
        action: 'quote.update',
        resourceType: 'quote',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { previousTotal: current.total_premium_minor, totalPremiumMinor: calc.totalPremiumMinor },
      });
      return (await findQuote(tx, id))!;
    });
    return toQuote(row);
  });

  app.post('/v1/quotes/:id/convert', async (req, reply) => {
    const p = requirePrincipal(req);
    const id = parseId(req);
    await loadAccessibleQuote(db, req, id, 'quote.convert');
    const policyId = await db.tx(async (tx) => {
      const quote = (await findQuote(tx, id, true))!;
      checkIfMatch(req, quote.version);
      assertQuoteActionable(quote.stored_status, quote.valid_until, todayUtc(), 'converted');
      const snap = (
        await tx.query<{ product_snapshot: ProductSnapshot }>(
          'SELECT product_snapshot FROM quotes WHERE id = $1',
          [id],
        )
      )[0]!.product_snapshot;
      const seq = (await tx.query<{ n: string | number }>(`SELECT nextval('policy_number_seq') AS n`))[0]!;
      const policyNumber = formatPolicyNumber(new Date().getUTCFullYear(), Number(seq.n));
      const newPolicyId = randomUUID();
      await tx.query(
        `INSERT INTO policies (id, policy_number, client_id, quote_id, product_id, product_name, coverages, inputs, premium_minor,
           currency, term_months, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'draft',$12)`,
        [
          newPolicyId,
          policyNumber,
          quote.client_id,
          id,
          quote.product_id,
          quote.product_name,
          JSON.stringify(quote.coverages),
          JSON.stringify(quote.inputs),
          quote.total_premium_minor,
          quote.currency,
          snap.termMonths,
          p.userId,
        ],
      );
      await addHistory(tx, newPolicyId, null, 'draft', p, `converted from quote ${id}`);
      const updated = await tx.query<{ version: number }>(
        `UPDATE quotes SET status = 'converted', policy_id = $2, version = version + 1, updated_at = now()
         WHERE id = $1 AND status = 'quoted' RETURNING version`,
        [id, newPolicyId],
      );
      await recordAudit(tx, {
        actor: p,
        action: 'quote.convert',
        resourceType: 'quote',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { policyId: newPolicyId, policyNumber },
      });
      await enqueueEvent(
        tx,
        makeEvent(
          {
            eventType: 'QuoteConverted',
            aggregateType: 'quote',
            aggregateId: id,
            aggregateVersion: updated[0]!.version,
            payload: { quoteId: id, policyId: newPolicyId, policyNumber, clientId: quote.client_id },
          },
          requestContext(req, SERVICE),
        ),
      );
      return newPolicyId;
    });
    return reply.status(201).send(await loadPolicyDetail(db, policyId, p.role === 'admin'));
  });
}
