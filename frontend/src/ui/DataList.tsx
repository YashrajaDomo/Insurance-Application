// The shared list pattern: filters + sort + table + pager, all done by the API (page, pageSize, sort, filters).
import { useState, type ReactNode } from 'react';
import { query } from '../api';
import { useApi } from '../hooks';
import { label } from '../format';
import type { Page } from '../types';
import { Field } from './Field';
import { PageState } from './PageState';
import { Pager } from './Pager';
import { Table, type Column } from './Table';

export interface Filter {
  name: string;
  label: string;
  /** A select with these values; otherwise a text box (or a date box when type is 'date'). */
  options?: string[];
  type?: 'text' | 'date';
}

interface Props<T> {
  path: string;
  columns: Column<T>[];
  rowKey?: (row: T) => string;
  filters?: Filter[];
  /** Allow-listed sort keys from the OpenAPI file; "-key" means descending. First is the default. */
  sorts?: string[];
  /** Fixed query parameters (e.g. clientId) that the user cannot change. */
  fixed?: Record<string, string>;
  emptyText?: string;
  /** Optional call to action shown when the list is empty. */
  emptyAction?: ReactNode;
  /** Starting filter values (e.g. a search term passed in the URL). */
  initial?: Record<string, string>;
  pageSize?: number;
  /** Change this number to reload the list after an action. */
  reloadKey?: number;
}

export function DataList<T>({
  path,
  columns,
  rowKey = (row) => (row as { id: string }).id,
  filters = [],
  sorts = [],
  fixed = {},
  emptyText,
  emptyAction,
  initial = {},
  pageSize = 20,
  reloadKey = 0,
}: Props<T>) {
  const [page, setPage] = useState(1);
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [sort, setSort] = useState(sorts[0] ?? '');

  const params: Record<string, string | number> = { ...fixed, page, pageSize, sort };
  for (const f of filters) {
    const v = values[f.name];
    if (v) params[f.name] = f.type === 'date' ? new Date(v).toISOString() : v;
  }
  const { data, error, loading } = useApi<Page<T>>(path + query(params), reloadKey);

  function change(name: string, value: string) {
    setValues({ ...values, [name]: value });
    setPage(1);
  }

  return (
    <div className="data-list">
      {(filters.length > 0 || sorts.length > 1) && (
        <div className="filters">
          {filters.map((f) => (
            <Field key={f.name} label={f.label}>
              {f.options ? (
                <select value={values[f.name] ?? ''} onChange={(e) => change(f.name, e.target.value)}>
                  <option value="">Any</option>
                  {f.options.map((o) => (
                    <option key={o} value={o}>
                      {label(o)}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={f.type ?? 'text'}
                  placeholder={f.type === 'date' ? undefined : `${f.label}…`}
                  value={values[f.name] ?? ''}
                  onChange={(e) => change(f.name, e.target.value)}
                />
              )}
            </Field>
          ))}
          {sorts.length > 1 && (
            <Field label="Sort">
              <select value={sort} onChange={(e) => setSort(e.target.value)}>
                {sorts.map((s) => (
                  <option key={s} value={s}>
                    {sortLabel(s)}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
      )}
      <PageState
        loading={loading && !data}
        error={error}
        empty={data?.data.length === 0}
        emptyText={emptyText}
        emptyAction={emptyAction}
      >
        {data && (
          <>
            <Table columns={columns} rows={data.data} rowKey={rowKey} />
            <Pager
              page={data.page.page}
              totalPages={data.page.totalPages}
              totalItems={data.page.totalItems}
              onPage={setPage}
            />
          </>
        )}
      </PageState>
    </div>
  );
}

/** Plain words for a sort key: "-createdAt" -> "Created · newest first", "-amountMinor" -> "Amount · highest first". */
function sortLabel(key: string): string {
  const desc = key.startsWith('-');
  const field = key.replace(/^-/, '');
  const name = field
    .replace(/(Minor|At)$/, '')
    .replace(/([A-Z])/g, ' $1')
    .toLowerCase();
  let order = desc ? 'Z–A' : 'A–Z';
  if (/(At|Date)$/.test(field)) order = desc ? 'newest first' : 'oldest first';
  else if (field.endsWith('Minor')) order = desc ? 'highest first' : 'lowest first';
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} · ${order}`;
}
