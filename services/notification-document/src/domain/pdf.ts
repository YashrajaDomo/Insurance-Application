// Tiny hand-written PDF 1.4 generator (Helvetica text lines, A4, multi-page) and the policy document layout.
import { formatMoney } from './templates.js';

const LINES_PER_PAGE = 50;
const MAX_LINE_CHARS = 95;

/** Keeps printable ASCII only and escapes the PDF string specials `\ ( )`. */
export function escapePdfText(text: string): string {
  return text
    .replace(/[^\x20-\x7e]/g, '?')
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');
}

function wrap(line: string): string[] {
  if (line.length <= MAX_LINE_CHARS) return [line];
  const out: string[] = [];
  for (let i = 0; i < line.length; i += MAX_LINE_CHARS) out.push(line.slice(i, i + MAX_LINE_CHARS));
  return out;
}

/** Builds a PDF whose pages contain the given text lines. The first line is drawn as a bold title. */
export function buildPdf(title: string, lines: string[]): Buffer {
  const all = lines.flatMap(wrap);
  const pages: string[][] = [];
  for (let i = 0; i < Math.max(all.length, 1); i += LINES_PER_PAGE)
    pages.push(all.slice(i, i + LINES_PER_PAGE));

  // Object numbers: 1 catalog, 2 pages, 3 font, 4 bold font, 5 info, then (page, content) pairs.
  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 6 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  objects[5] = `<< /Title (${escapePdfText(title)}) /Producer (insurance notification-document) >>`;
  pages.forEach((pageLines, i) => {
    const pageId = pageIds[i]!;
    let stream = 'BT\n';
    let y = 800;
    if (i === 0) {
      stream += `/F2 16 Tf 50 ${y} Td (${escapePdfText(title)}) Tj\n`;
      stream += '/F1 11 Tf 0 -28 Td\n';
      y -= 28;
    } else {
      stream += `/F1 11 Tf 50 ${y} Td\n`;
    }
    for (const line of pageLines) stream += `(${escapePdfText(line)}) Tj 0 -14 Td\n`;
    stream += 'ET';
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
    objects[pageId + 1] =
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
  });

  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  for (let n = 1; n < objects.length; n++) {
    offsets[n] = Buffer.byteLength(out, 'latin1');
    out += `${n} 0 obj\n${objects[n]}\nendobj\n`;
  }
  const xrefAt = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objects.length; n++) out += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export interface PolicyDocumentData {
  policyNumber: string;
  productName: string;
  clientName: string;
  premiumMinor: number;
  currency: string;
  effectiveDate: string;
  expiryDate: string;
  renewalDate: string;
  coverages: {
    code: string;
    name: string;
    limitMinor: number;
    deductibleMinor: number;
    premiumMinor: number;
  }[];
}

export function buildPolicyPdf(p: PolicyDocumentData): Buffer {
  const lines = [
    `Policy number: ${p.policyNumber}`,
    `Product: ${p.productName}`,
    `Policyholder: ${p.clientName}`,
    `Total premium: ${formatMoney(p.premiumMinor, p.currency)}`,
    `Effective date: ${p.effectiveDate}`,
    `Expiry date: ${p.expiryDate}`,
    `Renewal date: ${p.renewalDate}`,
    '',
    'Coverages:',
    ...p.coverages.map(
      (c) =>
        `- ${c.name} (${c.code}): limit ${formatMoney(c.limitMinor, p.currency)}, deductible ${formatMoney(
          c.deductibleMinor,
          p.currency,
        )}, premium ${formatMoney(c.premiumMinor, p.currency)}`,
    ),
  ];
  return buildPdf(`Insurance Policy ${p.policyNumber}`, lines);
}
