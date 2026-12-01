/** Unit tests for customer rules and the product status machine (AC-CUS-02, AC-PRD-03). */
import { describe, expect, it } from 'vitest';
import { escapeLike, isProfileComplete, maskNationalId } from './customer.js';
import { isEditable, nextStatus } from './product-lifecycle.js';

const address = { line1: '1 Main St', city: 'Springfield', region: 'IL', postalCode: '62701', country: 'US' };

describe('customer rules', () => {
  it('[AC-CUS-02] masks national IDs to the last four characters', () => {
    expect(maskNationalId('123-45-6789')).toBe('***-**-6789');
    expect(maskNationalId('AB12')).toBe('***-**-AB12');
    expect(maskNationalId(null)).toBeNull();
  });

  it('[AC-CUS-02] profile is complete only with fullName, dateOfBirth and address', () => {
    expect(isProfileComplete({ fullName: 'Carol', dateOfBirth: '1990-01-01', address })).toBe(true);
    expect(isProfileComplete({ fullName: ' ', dateOfBirth: '1990-01-01', address })).toBe(false);
    expect(isProfileComplete({ fullName: 'Carol', dateOfBirth: null, address })).toBe(false);
    expect(isProfileComplete({ fullName: 'Carol', dateOfBirth: '1990-01-01', address: null })).toBe(false);
  });

  it('[AC-CUS-04] escapes LIKE wildcards in search terms', () => {
    expect(escapeLike('50%_off\\')).toBe('50\\%\\_off\\\\');
  });
});

describe('product lifecycle', () => {
  it('[AC-PRD-03] draft -> active -> retired; retired is terminal', () => {
    expect(nextStatus('draft', 'publish')).toBe('active');
    expect(nextStatus('active', 'retire')).toBe('retired');
    expect(nextStatus('active', 'publish')).toBeUndefined();
    expect(nextStatus('draft', 'retire')).toBeUndefined();
    expect(nextStatus('retired', 'publish')).toBeUndefined();
    expect(nextStatus('retired', 'retire')).toBeUndefined();
    expect(isEditable('retired')).toBe(false);
    expect(isEditable('draft') && isEditable('active')).toBe(true);
  });
});
