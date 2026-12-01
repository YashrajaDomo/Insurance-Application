/** Product status machine: draft -> active -> retired (retired is terminal). Pure. */
import type { ProductStatus } from './types.js';

export type ProductCommand = 'publish' | 'retire';

const TRANSITIONS: Record<ProductCommand, { from: ProductStatus; to: ProductStatus }> = {
  publish: { from: 'draft', to: 'active' },
  retire: { from: 'active', to: 'retired' },
};

/** Returns the target status, or undefined when the command is not allowed from `current`. */
export function nextStatus(current: ProductStatus, command: ProductCommand): ProductStatus | undefined {
  const t = TRANSITIONS[command];
  return t.from === current ? t.to : undefined;
}

export function targetStatus(command: ProductCommand): ProductStatus {
  return TRANSITIONS[command].to;
}

/** Content (name, description, coverages, pricing) can be edited while draft or active, never once retired. */
export function isEditable(status: ProductStatus): boolean {
  return status !== 'retired';
}
