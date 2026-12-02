#!/usr/bin/env node
// Generates the 10 sample knowledge-base PDFs (fictional insurer, clearly marked SAMPLE) and a manifest.
// Output is deterministic (fixed dates in PDF metadata), so re-running gives byte-identical files and the
// knowledge base's duplicate detection recognises them.
// Usage: node scripts/kb/generate-sample-docs.mjs [outDir]   (default docs/knowledge-base/samples)
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { COMPANY, SUPPORT, healthPolicy, lifePolicy, motorPolicy } from './content-policies.mjs';
import { healthCoverage, lifeCoverage } from './content-coverage.mjs';
import { healthClaims, lifeClaims, motorClaims } from './content-claims.mjs';
import { premiumGuidelines, requiredDocuments } from './content-general.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = path.resolve(process.argv[2] ?? path.join(root, 'docs/knowledge-base/samples'));

export const DOCUMENTS = [
  healthPolicy,
  lifePolicy,
  motorPolicy,
  healthCoverage,
  lifeCoverage,
  healthClaims,
  lifeClaims,
  motorClaims,
  requiredDocuments,
  premiumGuidelines,
];

const EFFECTIVE = 'Effective 1 January 2026';
const FIXED_DATE = new Date('2026-01-01T00:00:00Z');
const BRAND = '#1d4f91';
const MUTED = '#5b6577';
const RED = '#b42318';
const M = { left: 60, right: 60, top: 78, bottom: 64 };

// The PDF standard fonts use WinAnsi encoding; map the few characters it lacks.
const safe = (s) => s.replace(/→/g, '>').replace(/≥/g, '>=').replace(/≤/g, '<=');

function render(doc) {
  const pdf = new PDFDocument({
    size: 'LETTER',
    margins: M,
    bufferPages: true,
    info: {
      Title: `${doc.title} (SAMPLE)`,
      Author: COMPANY,
      Subject: `${doc.description} Fictional sample document for demonstration and testing.`,
      Keywords: `sample, demo, fictional, insurance, ${doc.category}, ${doc.id}`,
      Creator: 'insurance-app scripts/kb/generate-sample-docs.mjs',
      Producer: 'PDFKit',
      CreationDate: FIXED_DATE,
      ModDate: FIXED_DATE,
    },
  });
  const chunks = [];
  pdf.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => pdf.on('end', () => resolve(Buffer.concat(chunks))));

  const width = pdf.page.width - M.left - M.right;
  const bottom = () => pdf.page.height - M.bottom;
  const ensure = (h) => {
    if (pdf.y + h > bottom()) pdf.addPage();
  };

  // ---- Title block ----
  pdf
    .font('Helvetica-Bold')
    .fontSize(9)
    .fillColor(BRAND)
    .text(COMPANY.toUpperCase(), { characterSpacing: 1 });
  pdf.moveDown(0.6);
  pdf.font('Helvetica-Bold').fontSize(22).fillColor('#101828').text(safe(doc.title));
  pdf.moveDown(0.3);
  pdf.font('Helvetica').fontSize(11).fillColor(MUTED).text(safe(doc.description));
  pdf.moveDown(0.8);

  const meta = [
    ['Document ID', doc.id],
    ['Product line', doc.category[0].toUpperCase() + doc.category.slice(1)],
    ['Version', `${doc.version} · ${EFFECTIVE}`],
    ['Issued by', COMPANY],
  ];
  for (const [k, v] of meta) {
    const y = pdf.y;
    pdf.font('Helvetica-Bold').fontSize(9).fillColor(MUTED).text(k, M.left, y, { width: 110 });
    pdf
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#101828')
      .text(v, M.left + 110, y, { width: width - 110 });
    pdf.moveDown(0.15);
  }
  pdf.moveDown(0.6);

  // Disclaimer box.
  const disclaimer =
    'SAMPLE / DEMO DOCUMENT. Northstar Assurance (Sample) is a fictional insurer. This document was created to ' +
    'demonstrate and test the insurance application. It is not an insurance contract, offer or advice, and its ' +
    'terms, amounts and contact details are invented.';
  pdf.font('Helvetica-Bold').fontSize(9);
  const dh = pdf.heightOfString(disclaimer, { width: width - 20 }) + 16;
  const dy = pdf.y;
  pdf.save().roundedRect(M.left, dy, width, dh, 4).fillAndStroke('#fef3f2', '#fecdca').restore();
  pdf.fillColor(RED).text(disclaimer, M.left + 10, dy + 8, { width: width - 20 });
  pdf.x = M.left;
  pdf.y = dy + dh + 14;

  // ---- Sections ----
  for (const s of doc.sections) {
    ensure(60);
    pdf.x = M.left;
    pdf.font('Helvetica-Bold').fontSize(13).fillColor(BRAND).text(safe(s.heading), { width });
    pdf.moveDown(0.35);
    pdf.font('Helvetica').fontSize(10).fillColor('#101828');
    for (const p of s.paragraphs ?? []) {
      ensure(30);
      pdf
        .font('Helvetica')
        .fontSize(10)
        .fillColor('#101828')
        .text(safe(p), { width, align: 'left', lineGap: 2 });
      pdf.moveDown(0.5);
    }
    if (s.bullets) list(pdf, s.bullets, false, width, ensure);
    if (s.numbered) list(pdf, s.numbered, true, width, ensure);
    if (s.table) table(pdf, s.table, width, ensure, bottom);
    if (s.faq) {
      for (const [q, a] of s.faq) {
        ensure(40);
        pdf
          .font('Helvetica-Bold')
          .fontSize(10)
          .fillColor('#101828')
          .text(`Q: ${safe(q)}`, { width });
        pdf.moveDown(0.15);
        pdf
          .font('Helvetica')
          .fontSize(10)
          .fillColor('#101828')
          .text(`A: ${safe(a)}`, { width, lineGap: 2 });
        pdf.moveDown(0.6);
      }
    }
    pdf.moveDown(0.5);
  }

  ensure(50);
  pdf.x = M.left;
  pdf.font('Helvetica-Bold').fontSize(11).fillColor(BRAND).text('Contact');
  pdf.font('Helvetica').fontSize(10).fillColor('#101828').text(SUPPORT, { width });

  // ---- Header and footer on every page ----
  const range = pdf.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    pdf.switchToPage(i);
    const keep = pdf.page.margins.bottom;
    pdf.page.margins.bottom = 0;
    pdf.font('Helvetica-Bold').fontSize(7.5).fillColor(RED);
    pdf.text('SAMPLE DOCUMENT · FICTIONAL INSURER · NOT A REAL INSURANCE CONTRACT', M.left, 30, {
      width,
      align: 'center',
      lineBreak: false,
    });
    pdf.font('Helvetica').fontSize(8).fillColor(MUTED);
    pdf.text(`${COMPANY} · ${doc.title}`, M.left, 44, { width, align: 'left', lineBreak: false });
    pdf
      .moveTo(M.left, 58)
      .lineTo(M.left + width, 58)
      .lineWidth(0.5)
      .strokeColor('#e4e7ec')
      .stroke();
    pdf.text(
      `${doc.id} · Version ${doc.version} · ${EFFECTIVE} · Page ${i + 1} of ${range.count}`,
      M.left,
      pdf.page.height - 40,
      { width, align: 'center', lineBreak: false },
    );
    pdf.page.margins.bottom = keep;
  }
  pdf.end();
  return done;
}

function list(pdf, items, numbered, width, ensure) {
  items.forEach((item, i) => {
    const marker = numbered ? `${i + 1}.` : '•';
    pdf.font('Helvetica').fontSize(10);
    const h = pdf.heightOfString(safe(item), { width: width - 18, lineGap: 2 });
    ensure(Math.min(h, 60) + 4);
    const y = pdf.y;
    pdf.fillColor(BRAND).text(marker, M.left, y, { width: 16 });
    pdf.fillColor('#101828').text(safe(item), M.left + 18, y, { width: width - 18, lineGap: 2 });
    pdf.moveDown(0.25);
  });
  pdf.x = M.left;
  pdf.moveDown(0.4);
}

function table(pdf, t, width, ensure, bottom) {
  const n = t.headers.length;
  // Wider first column; the rest share the remaining width.
  const first = n === 2 ? 0.4 : n === 3 ? 0.3 : n === 4 ? 0.28 : 0.22;
  const widths = [width * first, ...Array(n - 1).fill((width * (1 - first)) / (n - 1))];
  const pad = 5;
  const rowHeight = (cells, bold) => {
    pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
    return (
      Math.max(...cells.map((c, i) => pdf.heightOfString(safe(String(c)), { width: widths[i] - pad * 2 }))) +
      pad * 2
    );
  };
  const drawRow = (cells, bold, fill) => {
    const h = rowHeight(cells, bold);
    let x = M.left;
    const y = pdf.y;
    cells.forEach((c, i) => {
      pdf.save().rect(x, y, widths[i], h).fillAndStroke(fill, '#d0d5dd').restore();
      pdf
        .font(bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(8.5)
        .fillColor(bold ? BRAND : '#101828')
        .text(safe(String(c)), x + pad, y + pad, { width: widths[i] - pad * 2 });
      x += widths[i];
    });
    pdf.x = M.left;
    pdf.y = y + h;
  };
  ensure(rowHeight(t.headers, true) + rowHeight(t.rows[0], false));
  drawRow(t.headers, true, '#edf3fb');
  t.rows.forEach((r, i) => {
    if (pdf.y + rowHeight(r, false) > bottom()) {
      pdf.addPage();
      drawRow(t.headers, true, '#edf3fb'); // repeat the header on the new page
    }
    drawRow(r, false, i % 2 ? '#f7f8fa' : '#ffffff');
  });
  pdf.moveDown(0.8);
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  const manifest = [];
  for (const doc of DOCUMENTS) {
    const bytes = await render(doc);
    writeFileSync(path.join(outDir, doc.file), bytes);
    manifest.push({
      id: doc.id,
      file: doc.file,
      title: doc.title,
      category: doc.category,
      visibility: 'public',
      description: doc.description,
      version: doc.version,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    console.log(`${doc.id}  ${doc.file}  ${(bytes.length / 1024).toFixed(1)} KB`);
  }
  writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify({ company: COMPANY, sample: true, documents: manifest }, null, 2) + '\n',
  );
  console.log(`\n${manifest.length} documents written to ${path.relative(root, outDir) || outDir}`);
}

await main();
