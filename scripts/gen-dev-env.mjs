#!/usr/bin/env node
// Creates a local .env from .env.example, replacing every CHANGE_ME with a fresh random value.
// Usage: node scripts/gen-dev-env.mjs [--force] [--out <file>]
// Output is for local development only; it is git-ignored and must never be committed.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes, generateKeyPairSync, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outIdx = process.argv.indexOf('--out');
const out = path.resolve(root, outIdx >= 0 ? process.argv[outIdx + 1] : '.env');
if (existsSync(out) && !process.argv.includes('--force')) {
  console.error(`${path.relative(root, out)} already exists; pass --force to overwrite it.`);
  process.exit(1);
}

// URL-safe so values can be embedded in postgres:// and amqp:// URLs without escaping.
const token = (bytes = 24) => randomBytes(bytes).toString('base64url');
const keyId = `dev-${new Date().toISOString().slice(0, 10)}`;

function signingKeys() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const entry = {
    kid: `sig-${randomUUID().slice(0, 8)}`,
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
  return `'${JSON.stringify([entry])}'`;
}

const generators = {
  OIDC_SIGNING_KEYS: signingKeys,
  DATA_ENCRYPTION_KEYS: () => `${keyId}:${randomBytes(32).toString('base64')}`,
  DATA_ENCRYPTION_ACTIVE_KEY: () => keyId,
  // Meets the usual policy: length >= 12 with upper, lower, digit and symbol.
  SEED_PASSWORD: () => `Dev-${token(9)}-9a!`,
};

const lines = readFileSync(path.join(root, '.env.example'), 'utf8').split(/\r?\n/);
const result = lines.map((line) => {
  const m = /^([A-Z0-9_]+)=CHANGE_ME$/.exec(line);
  if (!m) return line;
  return `${m[1]}=${(generators[m[1]] ?? token)()}`;
});
writeFileSync(out, result.join('\n'), { mode: 0o600 });
console.log(
  `wrote ${path.relative(root, out)} (dev-only secrets). Seed users log in with SEED_PASSWORD from that file.`,
);
