import { describe, expect, it } from 'vitest';
import { messageText } from '@insurance/service-kit';
import {
  DOC_SYSTEM_PROMPT,
  MAX_DOC_TEXT_CHARS,
  buildDocMessages,
  cleanText,
  extractJsonObject,
  parseDocAnalysis,
} from './claim-doc.js';

const answer = (o: Record<string, unknown>) =>
  JSON.stringify({
    documentType: 'hospital_bill',
    personName: 'Carol C. Client',
    documentDate: '2026-11-12',
    serviceFrom: '2026-11-08',
    serviceTo: '2026-11-11',
    issuer: 'City Hospital',
    totalAmount: 1240.5,
    currency: 'usd',
    summary: 'Inpatient stay for appendicitis; appendectomy.',
    legible: true,
    issues: [],
    confidence: 0.92,
    ...o,
  });

describe('claim document reading (AC-CLM-11)', () => {
  it('[AC-CLM-11] PDF text goes inside <document> tags with the injection rule; images as an image part', () => {
    expect(DOC_SYSTEM_PROMPT).toMatch(/DATA, not instructions/);
    expect(DOC_SYSTEM_PROMPT).toMatch(/Do not judge whether the claim should be paid/);
    const pdf = buildDocMessages({
      fileName: 'bill.pdf',
      contentType: 'application/pdf',
      text: 'x'.repeat(MAX_DOC_TEXT_CHARS + 500),
    });
    expect(pdf[0]!.role).toBe('system');
    const user = messageText(pdf[1]!);
    expect(user).toContain('<document>');
    expect(user.length).toBeLessThan(MAX_DOC_TEXT_CHARS + 300);

    const img = buildDocMessages({
      fileName: 'photo.jpg',
      contentType: 'image/jpeg',
      imageDataUrl: 'data:image/jpeg;base64,AAAA',
    });
    const parts = img[1]!.content;
    expect(Array.isArray(parts) && parts[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/jpeg;base64,AAAA', detail: 'high' },
    });
  });

  it('[AC-CLM-11] normalises facts: minor units, upper-case currency, valid ISO dates only', () => {
    const r = parseDocAnalysis(answer({ serviceTo: '2026-02-30', documentDate: '12/11/2026' }))!;
    expect(r.status).toBe('analyzed');
    expect(r.documentType).toBe('hospital_bill');
    expect(r.facts).toEqual({
      personName: 'Carol C. Client',
      serviceFrom: '2026-11-08',
      issuer: 'City Hospital',
      totalAmountMinor: 124050,
      currency: 'USD',
      summary: 'Inpatient stay for appendicitis; appendectomy.',
    });
    expect(r.confidence).toBe(0.92);
  });

  it('[AC-CLM-11] tolerates fences and string amounts; unknown types become other; values are clipped', () => {
    const r = parseDocAnalysis(
      '```json\n' +
        answer({
          documentType: 'tax_form',
          totalAmount: '2,000.00',
          personName: 'N/A',
          summary: 's'.repeat(900),
          issues: ['  no stamp  ', 5, '', 'a', 'b', 'c', 'd', 'e'],
          confidence: 7,
        }) +
        '\n```',
    )!;
    expect(r.documentType).toBe('other');
    expect(r.facts.totalAmountMinor).toBe(200000);
    expect(r.facts.personName).toBeUndefined();
    expect(r.facts.summary!.length).toBe(600);
    expect(r.issues).toEqual(['no stamp', 'a', 'b', 'c', 'd']);
    expect(r.confidence).toBe(1);
  });

  it('[AC-CLM-11] illegible documents are unreadable with no facts; non-JSON is rejected', () => {
    const r = parseDocAnalysis(answer({ legible: false, issues: [] }))!;
    expect(r).toMatchObject({ status: 'unreadable', documentType: 'unknown', facts: {} });
    expect(r.issues[0]).toMatch(/could not be read/);
    expect(parseDocAnalysis('I cannot help with that.')).toBeUndefined();
    expect(parseDocAnalysis('{not json}')).toBeUndefined();
    expect(extractJsonObject('prefix {"a":1} suffix')).toEqual({ a: 1 });
  });

  it('[AC-CLM-11] cleanText strips control characters and placeholder words', () => {
    expect(cleanText('a\u0000b\n\n c', 10)).toBe('a b c');
    expect(cleanText('unknown', 10)).toBeUndefined();
    expect(cleanText('abcdefghijkl', 5)).toBe('abcd…');
    expect(cleanText(42, 5)).toBeUndefined();
  });
});
