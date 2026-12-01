// Unit tests for upload file rules: magic bytes, filename sanitising, Content-Disposition.
import { describe, expect, it } from 'vitest';
import { contentDisposition, detectContentType, sanitizeFileName } from './files.js';

describe('files', () => {
  it('[AC-DOC-03] detects PDF, PNG and JPEG by magic bytes', () => {
    expect(detectContentType(Buffer.from('%PDF-1.4\n'))).toBe('application/pdf');
    expect(detectContentType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe(
      'image/png',
    );
    expect(detectContentType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectContentType(Buffer.from('MZ\x90\x00'))).toBeUndefined();
    expect(detectContentType(Buffer.from('<html>'))).toBeUndefined();
  });

  it('[AC-DOC-03] strips directories, control characters and limits length', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFileName('C:\\Windows\\evil.pdf')).toBe('evil.pdf');
    expect(sanitizeFileName('a\u0000b\nc\u202e.pdf')).toBe('abc.pdf');
    expect(sanitizeFileName('..')).toBe('document');
    expect(sanitizeFileName('')).toBe('document');
    expect(sanitizeFileName(undefined)).toBe('document');
    expect(Array.from(sanitizeFileName('é'.repeat(400)))).toHaveLength(255);
  });

  it('[AC-DOC-04] builds an attachment disposition with an encoded UTF-8 name', () => {
    expect(contentDisposition('rapport "final" é.pdf')).toBe(
      `attachment; filename="rapport _final_ _.pdf"; filename*=UTF-8''rapport%20%22final%22%20%C3%A9.pdf`,
    );
  });
});
