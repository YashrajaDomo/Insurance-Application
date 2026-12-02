// Text extraction for knowledge-base files: PDF (per page, via unpdf/pdf.js), DOCX (mammoth) and UTF-8 text.
import type { PageText } from '../domain/chunking.js';
import type { KbContentType } from '../domain/kb-files.js';

/** Extraction problems are permanent for the given bytes: retrying the same file will not help. */
export class ExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExtractionError';
  }
}

export interface Extracted {
  pages: PageText[];
  pageCount?: number;
  chars: number;
}

export async function extractText(data: Buffer, contentType: KbContentType): Promise<Extracted> {
  let pages: PageText[];
  let pageCount: number | undefined;
  try {
    if (contentType === 'application/pdf') {
      const { getDocumentProxy, extractText: pdfText } = await import('unpdf');
      const pdf = await getDocumentProxy(new Uint8Array(data));
      const { totalPages, text } = await pdfText(pdf, { mergePages: false });
      pageCount = totalPages;
      pages = text.map((t, i) => ({ page: i + 1, text: t }));
      await pdf.cleanup().catch(() => undefined);
    } else if (contentType === 'text/plain') {
      pages = [{ text: new TextDecoder('utf-8', { fatal: true }).decode(data) }];
    } else {
      const mammoth = (await import('mammoth')).default;
      const { value } = await mammoth.extractRawText({ buffer: data });
      pages = [{ text: value }];
    }
  } catch (err) {
    throw new ExtractionError(`Could not read the file: ${(err as Error).message.slice(0, 200)}`);
  }
  const chars = pages.reduce((n, p) => n + p.text.trim().length, 0);
  if (chars < 20) {
    throw new ExtractionError(
      'No extractable text found (scanned/image-only documents are not supported; OCR is not enabled)',
    );
  }
  return { pages, ...(pageCount !== undefined ? { pageCount } : {}), chars };
}
