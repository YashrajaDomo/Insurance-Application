/**
 * Product endpoints (AC-PRD-01..06). Everyone reads (non-admins only see `active` products);
 * only admins create, edit, publish and retire. Every change bumps `version` and emits a full
 * ProductUpdated snapshot; coverage/pricing changes also bump `pricingVersion`.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  AppError,
  enqueueEvent,
  idempotencyKey,
  invalidTransition,
  makeEvent,
  notFound,
  parse,
  recordAudit,
  requestContext,
  requirePrincipal,
  runListQuery,
  withIdempotency,
  type Db,
  type Principal,
  type Tx,
} from '@insurance/service-kit';
import { SERVICE } from '../config.js';
import { publishReadinessErrors, validateCoverages, validatePricing } from '../domain/pricing-validation.js';
import { isEditable, nextStatus, targetStatus, type ProductCommand } from '../domain/product-lifecycle.js';
import type { Product } from '../domain/types.js';
import {
  findProduct,
  getProductForUpdate,
  insertProduct,
  PRODUCT_COLUMNS,
  saveProduct,
  toProduct,
  toSnapshot,
} from '../products-repo.js';
import {
  coveragesBodySchema,
  createProductSchema,
  patchProductSchema,
  pricingSchema,
  productIdParams,
  productListQuery,
} from '../schemas.js';
import { assertVersion, auditDenied, ifMatchVersion } from './helpers.js';

function failIfInvalid(errors: { path: string; message: string }[], message = 'Invalid product definition') {
  if (errors.length) throw new AppError('VALIDATION_FAILED', message, errors);
}

/** Emits ProductUpdated + success audit inside the mutation's transaction. */
async function recordProductChange(
  tx: Tx,
  req: FastifyRequest,
  product: Product,
  action: string,
  details: Record<string, unknown> = {},
) {
  const ctx = requestContext(req, SERVICE);
  await recordAudit(tx, {
    actor: { userId: ctx.actor.userId, role: ctx.actor.role },
    action,
    resourceType: 'product',
    resourceId: product.id,
    outcome: 'success',
    correlationId: req.correlationId,
    details: {
      code: product.code,
      version: product.version,
      pricingVersion: product.pricingVersion,
      ...details,
    },
  });
  await enqueueEvent(
    tx,
    makeEvent(
      {
        eventType: 'ProductUpdated',
        aggregateType: 'product',
        aggregateId: product.id,
        aggregateVersion: product.version,
        payload: toSnapshot(product),
      },
      ctx,
    ),
  );
}

export function registerProductRoutes(app: FastifyInstance, db: Db) {
  /** Admin check for mutations; a denial is audited before the 403 is thrown. */
  async function requireAdmin(
    req: FastifyRequest,
    action: string,
    resourceId: string | null,
  ): Promise<Principal> {
    const p = requirePrincipal(req);
    if (p.role !== 'admin') {
      await auditDenied(db, req, action, 'product', resourceId, 'role');
      throw new AppError('FORBIDDEN', 'Only admins can manage products');
    }
    return p;
  }

  app.get('/v1/products', async (req) => {
    const p = requirePrincipal(req);
    const q = parse(productListQuery, req.query);
    const where: string[] = [];
    const params: unknown[] = [];
    if (p.role !== 'admin') where.push(`status = 'active'`);
    if (q.status) {
      params.push(q.status);
      where.push(`status = $${params.length}`);
    }
    if (q.line) {
      params.push(q.line);
      where.push(`line = $${params.length}`);
    }
    const page = await runListQuery<Parameters<typeof toProduct>[0]>(db, {
      select: PRODUCT_COLUMNS,
      from: 'products',
      where,
      params,
      sortable: { name: 'name', code: 'code', createdAt: 'created_at' },
      defaultSort: 'name',
      query: q,
    });
    return { data: page.data.map(toProduct), page: page.page };
  });

  app.get('/v1/products/:id', async (req) => {
    const p = requirePrincipal(req);
    const { id } = parse(productIdParams, req.params);
    const product = await findProduct(db, id);
    // Non-admins cannot see draft/retired products: answer as if they did not exist.
    if (!product || (p.role !== 'admin' && product.status !== 'active')) throw notFound('Product');
    return product;
  });

  app.post('/v1/products', async (req, reply) => {
    const p = await requireAdmin(req, 'product.create', null);
    const body = parse(createProductSchema, req.body);
    failIfInvalid([...validatePricing(body), ...validateCoverages(body.coverages)]);
    const key = idempotencyKey(req, false);

    const create = async (tx: Tx) => {
      const product = await insertProduct(tx, { id: randomUUID(), status: 'draft', ...body });
      await recordProductChange(tx, req, product!, 'product.create');
      return { status: 201, body: product! };
    };

    const result = key
      ? await withIdempotency(db, p.userId, key, body, create)
      : { ...(await db.tx(create)), replayed: false };
    if (result.replayed) reply.header('Idempotent-Replayed', 'true');
    return reply.status(result.status).header('location', `/v1/products/${result.body.id}`).send(result.body);
  });

  /**
   * Shared flow for every edit of an existing product (caller has already checked the admin role
   * and validated the body): If-Match, row lock, editable check, apply, persist, audit, emit.
   */
  async function editProduct(
    req: FastifyRequest,
    id: string,
    action: string,
    pricingChanged: boolean,
    change: (current: Product) => Product,
  ): Promise<Product> {
    const expected = ifMatchVersion(req);
    return db.tx(async (tx) => {
      const current = await getProductForUpdate(tx, id);
      assertVersion(expected, current.version);
      if (!isEditable(current.status)) throw new AppError('CONFLICT', 'Retired products cannot be modified');
      const next = change(current);
      // An active product must stay quotable after the edit.
      if (current.status === 'active')
        failIfInvalid(publishReadinessErrors(next), 'Change would make the active product invalid');
      const saved = await saveProduct(tx, next, { pricingChanged });
      await recordProductChange(tx, req, saved, action);
      return saved;
    });
  }

  app.patch('/v1/products/:id', async (req) => {
    const { id } = parse(productIdParams, req.params);
    await requireAdmin(req, 'product.update', id);
    const body = parse(patchProductSchema, req.body);
    return editProduct(req, id, 'product.update', false, (current) => ({ ...current, ...body }));
  });

  app.put('/v1/products/:id/coverages', async (req) => {
    const { id } = parse(productIdParams, req.params);
    await requireAdmin(req, 'product.coverages.replace', id);
    const body = parse(coveragesBodySchema, req.body);
    failIfInvalid(validateCoverages(body.coverages));
    return editProduct(req, id, 'product.coverages.replace', true, (current) => ({
      ...current,
      coverages: body.coverages,
    }));
  });

  app.put('/v1/products/:id/pricing', async (req) => {
    const { id } = parse(productIdParams, req.params);
    await requireAdmin(req, 'product.pricing.replace', id);
    const body = parse(pricingSchema, req.body);
    failIfInvalid(validatePricing(body));
    return editProduct(req, id, 'product.pricing.replace', true, (current) => ({ ...current, ...body }));
  });

  async function transition(req: FastifyRequest, command: ProductCommand): Promise<Product> {
    const { id } = parse(productIdParams, req.params);
    const action = `product.${command}`;
    await requireAdmin(req, action, id);
    const expected = ifMatchVersion(req);
    return db.tx(async (tx) => {
      const current = await getProductForUpdate(tx, id);
      assertVersion(expected, current.version);
      const to = nextStatus(current.status, command);
      if (!to) throw invalidTransition('Product', current.status, targetStatus(command));
      if (command === 'publish')
        failIfInvalid(publishReadinessErrors(current), 'Product is not ready to publish');
      const saved = await saveProduct(
        tx,
        { ...current, status: to },
        {
          pricingChanged: false,
          published: command === 'publish',
          retired: command === 'retire',
        },
      );
      await recordProductChange(tx, req, saved, action, { from: current.status, to });
      return saved;
    });
  }

  app.post('/v1/products/:id/publish', async (req) => transition(req, 'publish'));
  app.post('/v1/products/:id/retire', async (req) => transition(req, 'retire'));
}
