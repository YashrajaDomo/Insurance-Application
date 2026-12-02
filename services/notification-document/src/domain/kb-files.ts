// Knowledge-base upload rules: PDF, DOCX and plain-text files only, detected from their bytes (not the name).

export const KB_CONTENT_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
] as const;
export type KbContentType = (typeof KB_CONTENT_TYPES)[number];

export const KB_CATEGORIES = ['health', 'life', 'motor', 'general'] as const;
export const KB_VISIBILITIES = ['public', 'internal', 'client'] as const;

const DOCX = KB_CONTENT_TYPES[1];
/** Types a browser may send for these files; the bytes decide the real type. */
const ACCEPTED_DECLARED = new Set<string>([...KB_CONTENT_TYPES, 'application/octet-stream', '']);

/**
 * The real type from the bytes and the extension:
 *  - `%PDF-` header -> PDF
 *  - ZIP header and a `.docx` name -> DOCX (the extractor then verifies word/document.xml exists)
 *  - `.txt` name, valid UTF-8 and no NUL bytes -> text
 */
export function detectKbContentType(data: Buffer, fileName: string): KbContentType | undefined {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (data.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])))
    return ext === 'docx' ? DOCX : undefined;
  if (ext === 'txt' && !data.includes(0) && isValidUtf8(data)) return 'text/plain';
  return undefined;
}

export function isAcceptedDeclaredType(mimetype: string): boolean {
  return ACCEPTED_DECLARED.has(mimetype.split(';')[0]!.trim().toLowerCase());
}

function isValidUtf8(data: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

/** Title from a file name: "health_insurance-policy.pdf" -> "health insurance policy". */
export function titleFromFileName(fileName: string): string {
  const base = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  return (base || 'Untitled document').slice(0, 200);
}
