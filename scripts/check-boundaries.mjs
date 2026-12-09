#!/usr/bin/env node
// Enforces service boundaries (ADR-007, NFR-04). Exits 1 on any violation.
//   1. A file in services/<a> must not import code from services/<b> (relative path or @insurance/<b>).
//   2. A file in services/<a> must not reference service <b>'s database (env name or postgres URL) or call
//      service <b> over HTTP (only identity-access JWKS is allowed, for token verification).
//   3. gateway/ and frontend/ must not import service code; frontend must not import the Node service kit.
//   4. docker-compose.yml: each service gets only its own DATABASE_URL; gateway/frontend get none.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVICES = {
  'identity-access': 'identity',
  'customer-product': 'customer',
  'quote-policy': 'quote_policy',
  claims: 'claims',
  'payments-billing': 'payments',
  'notification-document': 'notification',
  'ai-agents': 'agents',
};
const CODE = /\.(ts|tsx|js|mjs|cjs|jsx|sql|json|ya?ml)$/;
const SKIP = new Set(['node_modules', 'dist', 'coverage', '.data', 'test-results', 'playwright-report']);
const violations = [];

function* walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (CODE.test(name)) yield full;
  }
}

const rel = (f) => path.relative(root, f).replaceAll('\\', '/');
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm;

function imports(file, text) {
  if (!/\.(ts|tsx|js|mjs|cjs|jsx)$/.test(file)) return [];
  return [...text.matchAll(IMPORT_RE)].map((m) => m[1]);
}

/** Returns the top-level area ("services/<x>", "gateway", "frontend", "libs/<x>") a specifier points into. */
function targetArea(file, spec) {
  if (spec.startsWith('@insurance/')) {
    const name = spec.slice('@insurance/'.length).split('/')[0];
    if (name in SERVICES) return `services/${name}`;
    return name === 'gateway' || name === 'frontend' ? name : `libs/${name}`;
  }
  if (!spec.startsWith('.')) return undefined;
  const parts = rel(path.resolve(path.dirname(file), spec)).split('/');
  return parts[0] === 'services' || parts[0] === 'libs' ? parts.slice(0, 2).join('/') : parts[0];
}

function checkArea(area, own) {
  for (const file of walk(path.join(root, area))) {
    const text = readFileSync(file, 'utf8');
    for (const spec of imports(file, text)) {
      const target = targetArea(file, spec);
      if (!target || target === own) continue;
      if (target.startsWith('services/')) violations.push(`${rel(file)} imports ${spec} (another service)`);
      if (area === 'frontend' && (target === 'gateway' || target.startsWith('libs/service-kit'))) {
        violations.push(`${rel(file)} imports ${spec} (frontend must use HTTP only)`);
      }
    }
    if (!own.startsWith('services/')) {
      if (/postgres(?:ql)?:\/\//.test(text) && area !== 'frontend')
        violations.push(`${rel(file)} references a database URL`);
      continue;
    }
    const me = own.slice('services/'.length);
    for (const [svc, db] of Object.entries(SERVICES)) {
      if (svc === me) continue;
      const envName = `${db.toUpperCase()}_DATABASE_URL`;
      if (text.includes(envName)) violations.push(`${rel(file)} references ${envName}`);
      if (new RegExp(`postgres(?:ql)?://[^\\s'"\`]*/${db}(?![\\w-])`).test(text)) {
        violations.push(`${rel(file)} references the ${db} database of ${svc}`);
      }
      const http = new RegExp(`https?://${svc}(?::\\d+)?(/[^\\s'"\`]*)?`, 'g');
      for (const m of text.matchAll(http)) {
        if (svc === 'identity-access' && (m[1] ?? '').startsWith('/.well-known/')) continue; // JWKS is allowed
        violations.push(`${rel(file)} calls ${svc} over HTTP (${m[0]}); use events instead`);
      }
    }
  }
}

for (const svc of Object.keys(SERVICES)) checkArea(`services/${svc}`, `services/${svc}`);
checkArea('gateway', 'gateway');
checkArea('frontend', 'frontend');

// docker-compose.yml: one DATABASE_URL per service, pointing at its own database.
const composeFile = path.join(root, 'docker-compose.yml');
if (existsSync(composeFile)) {
  const compose = parse(readFileSync(composeFile, 'utf8'), { merge: true });
  for (const [name, def] of Object.entries(compose.services ?? {})) {
    const env = Array.isArray(def.environment)
      ? Object.fromEntries(def.environment.map((e) => e.split(/=(.*)/s).slice(0, 2)))
      : (def.environment ?? {});
    for (const [key, value] of Object.entries(env)) {
      const v = String(value ?? '');
      const dbs = [...v.matchAll(/postgres(?:ql)?:\/\/[^\s/]*\/([a-z_]+)/g)].map((m) => m[1]);
      if (!dbs.length) continue;
      if (!(name in SERVICES))
        violations.push(`docker-compose.yml: ${name}.${key} must not hold a database URL`);
      else if (key !== 'DATABASE_URL' || dbs.some((d) => d !== SERVICES[name])) {
        violations.push(
          `docker-compose.yml: ${name}.${key} points at ${dbs.join(', ')} (own db is ${SERVICES[name]})`,
        );
      }
    }
  }
}

if (violations.length) {
  console.error(`${violations.length} boundary violation(s):`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
console.log('boundaries OK: no cross-service imports, database references or HTTP calls');
