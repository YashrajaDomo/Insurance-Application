#!/usr/bin/env node
// Removes build and test output everywhere in the repo (never touches node_modules or .git).
// Usage: node scripts/clean.mjs [--dry-run]
import { readdirSync, statSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = new Set(['dist', 'coverage', '.data', 'test-results', 'playwright-report']);
const dryRun = process.argv.includes('--dry-run');

function sweep(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue;
    const full = path.join(dir, name);
    if (!statSync(full).isDirectory()) continue;
    if (TARGETS.has(name)) {
      console.log(`${dryRun ? 'would remove' : 'removed'} ${path.relative(root, full)}`);
      if (!dryRun) rmSync(full, { recursive: true, force: true });
    } else {
      sweep(full);
    }
  }
}

sweep(root);
