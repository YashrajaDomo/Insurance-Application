#!/usr/bin/env node
// Acceptance-criteria traceability: which AC IDs from docs/requirements.md have tests.
// Test names carry IDs in brackets, e.g. it('[AC-CLM-02] rejects paid -> under_review') or '[AC-IAM-01, AC-IAM-02]'.
// Usage: node scripts/trace-acs.mjs [--strict] [--json]
//   --strict  exit 1 if any AC has no test or a test references an unknown AC
//   --json    print machine-readable output
// In GitHub Actions the table is also appended to the job summary.
import { readFileSync, readdirSync, statSync, existsSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const strict = process.argv.includes('--strict');
const asJson = process.argv.includes('--json');
const SKIP = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.git',
  '.data',
  'test-results',
  'playwright-report',
]);

const requirements = readFileSync(path.join(root, 'docs/requirements.md'), 'utf8');
const defined = [...new Set([...requirements.matchAll(/\*\*(AC-[A-Z]+-\d+)\*\*/g)].map((m) => m[1]))];

function* testFiles(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) yield* testFiles(full);
    else if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(name)) yield full;
  }
}

/** Expands "AC-IAM-01..03" into AC-IAM-01, AC-IAM-02, AC-IAM-03. */
function expand(id) {
  const m = /^(AC-[A-Z]+-)(\d+)\.\.(\d+)$/.exec(id);
  if (!m) return [id];
  const out = [];
  for (let n = Number(m[2]); n <= Number(m[3]); n++)
    out.push(`${m[1]}${String(n).padStart(m[2].length, '0')}`);
  return out;
}

const layerOf = (f) => /\.(unit|contract|integration|e2e)\.test\./.exec(f)?.[1] ?? 'other';
const coverage = new Map(defined.map((id) => [id, { tests: 0, layers: new Set(), files: new Set() }]));
const unknown = new Map();

for (const file of existsSync(root) ? testFiles(root) : []) {
  const text = readFileSync(file, 'utf8');
  const relFile = path.relative(root, file).replaceAll('\\', '/');
  for (const tag of text.matchAll(/\[([^\]\n]*AC-[A-Z]+-\d+[^\]\n]*)\]/g)) {
    const ids = [...tag[1].matchAll(/AC-[A-Z]+-\d+(?:\.\.\d+)?/g)].flatMap((m) => expand(m[0]));
    for (const id of new Set(ids)) {
      const entry = coverage.get(id);
      if (!entry) {
        unknown.set(id, relFile);
        continue;
      }
      entry.tests++;
      entry.layers.add(layerOf(relFile));
      entry.files.add(relFile);
    }
  }
}

const rows = defined.map((id) => {
  const c = coverage.get(id);
  return { id, tests: c.tests, layers: [...c.layers].sort().join(','), files: c.files.size };
});
const missing = rows.filter((r) => r.tests === 0).map((r) => r.id);

if (asJson) {
  console.log(JSON.stringify({ rows, missing, unknown: Object.fromEntries(unknown) }, null, 2));
} else {
  const lines = ['| AC | tests | layers | files |', '|---|---:|---|---:|'];
  for (const r of rows) lines.push(`| ${r.id} | ${r.tests || '**0**'} | ${r.layers || '-'} | ${r.files} |`);
  const summary = `\n${defined.length - missing.length}/${defined.length} acceptance criteria have at least one test.`;
  console.log(lines.join('\n') + summary);
  if (missing.length) console.log(`Missing: ${missing.join(', ')}`);
  for (const [id, f] of unknown) console.log(`Unknown AC referenced: ${id} (${f})`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## AC traceability\n\n${lines.join('\n')}\n${summary}\n`,
    );
  }
}

if (strict && (missing.length || unknown.size)) process.exit(1);
