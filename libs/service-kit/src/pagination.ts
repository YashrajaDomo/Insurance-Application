import { z } from 'zod';
import { AppError } from './errors.js';
import type { Queryable } from './db.js';

/**
 * Shared list-API conventions (docs/api-guidelines.md#lists):
 *   ?page=1&pageSize=20&sort=-createdAt&<filters>
 * Response: { data: T[], page: { page, pageSize, totalItems, totalPages } }
 * Sort is always made stable by appending the primary key as a tiebreaker.
 */
export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  sort: z
    .string()
    .regex(/^-?[a-zA-Z]+$/, 'sort must be a field name optionally prefixed with -')
    .optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

export interface Page<T> {
  data: T[];
  page: { page: number; pageSize: number; totalItems: number; totalPages: number };
}

export interface ListSpec {
  select: string;
  from: string;
  where: string[];
  params: unknown[];
  /** Map of public sort key -> SQL column. Anything else is rejected. */
  sortable: Record<string, string>;
  defaultSort: string;
  /** Column used as a stable tiebreaker. */
  idColumn?: string;
  query: ListQuery;
}

export function orderBy(
  spec: Pick<ListSpec, 'sortable' | 'defaultSort' | 'idColumn'>,
  sort?: string,
): string {
  const s = sort ?? spec.defaultSort;
  const desc = s.startsWith('-');
  const key = desc ? s.slice(1) : s;
  const column = spec.sortable[key];
  if (!column) {
    throw new AppError('VALIDATION_FAILED', 'Unsupported sort field', [
      { path: 'sort', message: `allowed: ${Object.keys(spec.sortable).join(', ')}` },
    ]);
  }
  const dir = desc ? 'DESC' : 'ASC';
  return `${column} ${dir}, ${spec.idColumn ?? 'id'} ${dir}`;
}

export async function runListQuery<T>(db: Queryable, spec: ListSpec): Promise<Page<T>> {
  const whereSql = spec.where.length ? `WHERE ${spec.where.join(' AND ')}` : '';
  const { page, pageSize } = spec.query;
  const params = [...spec.params];
  const countRows = await db.query<{ n: string | number }>(
    `SELECT count(*) AS n FROM ${spec.from} ${whereSql}`,
    params,
  );
  const totalItems = Number(countRows[0]?.n ?? 0);
  params.push(pageSize, (page - 1) * pageSize);
  const data = await db.query<T>(
    `SELECT ${spec.select} FROM ${spec.from} ${whereSql} ORDER BY ${orderBy(spec, spec.query.sort)}
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return { data, page: { page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) } };
}
