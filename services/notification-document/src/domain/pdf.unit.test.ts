// Unit tests for the minimal PDF generator.
import { describe, expect, it } from 'vitest';
import { buildPdf, buildPolicyPdf, escapePdfText } from './pdf.js';

/** Checks that each xref entry points at the start of "<n> 0 obj". */
function xrefIsValid(pdf: Buffer): boolean {
  const text = pdf.toString('latin1');
  const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(text)![1]);
  const xref = text.slice(startxref);
  const entries = [...xref.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  return entries.every((offset, i) => text.startsWith(`${i + 1} 0 obj`, offset));
}

describe('pdf', () => {
  it('[AC-DOC-01] produces a structurally valid PDF 1.4', () => {
    const pdf = buildPdf('Title', ['line 1', 'line 2']);
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(xrefIsValid(pdf)).toBe(true);
  });

  it('[AC-DOC-01] escapes special characters and drops non-ASCII', () => {
    expect(escapePdfText('a(b)c\\d')).toBe('a\\(b\\)c\\\\d');
    expect(escapePdfText('é\n')).toBe('??');
    const text = buildPdf('x', ['evil) Tj (inject']).toString('latin1');
    expect(text).toContain('(evil\\) Tj \\(inject) Tj');
  });

  it('[AC-DOC-01] paginates long content', () => {
    const pdf = buildPdf(
      'Long',
      Array.from({ length: 120 }, (_, i) => `line ${i}`),
    );
    expect(pdf.toString('latin1')).toContain('/Count 3');
    expect(xrefIsValid(pdf)).toBe(true);
  });

  it('[AC-DOC-01] policy document includes number, product, client, coverages, premium and dates', () => {
    const text = buildPolicyPdf({
      policyNumber: 'POL-2026-000001',
      productName: 'Standard Auto',
      clientName: 'Carol Client',
      premiumMinor: 123456,
      currency: 'USD',
      effectiveDate: '2026-01-01',
      expiryDate: '2026-12-31',
      renewalDate: '2026-12-01',
      coverages: [
        {
          code: 'LIAB',
          name: 'Liability',
          limitMinor: 10000000,
          deductibleMinor: 50000,
          premiumMinor: 20000,
        },
      ],
    }).toString('latin1');
    for (const s of [
      'POL-2026-000001',
      'Standard Auto',
      'Carol Client',
      'USD 1234.56',
      '2026-01-01',
      '2026-12-31',
      '2026-12-01',
      'Liability \\(LIAB\\): limit USD 100000.00, deductible USD 500.00',
    ]) {
      expect(text).toContain(s);
    }
  });
});
