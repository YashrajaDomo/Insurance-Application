/** Pure customer-profile rules (docs/domain-model.md §2). */

export interface Address {
  line1: string;
  line2?: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
}

/** profileComplete = fullName && dateOfBirth && address present. */
export function isProfileComplete(p: {
  fullName: string | null | undefined;
  dateOfBirth: string | null | undefined;
  address: Address | null | undefined;
}): boolean {
  return Boolean(p.fullName && p.fullName.trim() && p.dateOfBirth && p.address);
}

/** National IDs are write-only; responses show only the last four characters, e.g. `***-**-1234`. */
export function maskNationalId(nationalId: string | null | undefined): string | null {
  if (!nationalId) return null;
  const alnum = nationalId.replace(/[^A-Za-z0-9]/g, '');
  return `***-**-${alnum.slice(-4)}`;
}

/** Escapes LIKE/ILIKE wildcards so user search text is matched literally (use with `ESCAPE '\'`). */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}
