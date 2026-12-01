#!/usr/bin/env node
// Validates every API and event contract. Exits 1 on any problem.
//   OpenAPI (contracts/openapi/*.yaml): version 3.1.x, info.version, operationId + responses on every
//   operation, unique operationIds, declared path params, every $ref resolves, response schemas compile.
//   Events (contracts/events/*.schema.json): every schema compiles (JSON Schema 2020-12), $id = file name,
//   and the set of events matches the table in docs/event-catalog.md (both directions).
// Usage: node scripts/validate-contracts.mjs [--require-all]   (--require-all: every service needs a contract)
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
const fail = (where, msg) => errors.push(`${where}: ${msg}`);
const list = (dir, re) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => re.test(f))
        .sort()
    : [];
const newAjv = () => {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  return ajv;
};

// ---------- OpenAPI ----------
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const openapiDir = path.join(root, 'contracts/openapi');
const specFiles = list(openapiDir, /\.ya?ml$/);
const docs = new Map(); // file name -> parsed document

function pointer(doc, ptr) {
  if (ptr === '' || ptr === '/') return doc;
  let cur = doc;
  for (const raw of ptr.replace(/^\//, '').split('/')) {
    const key = decodeURIComponent(raw).replaceAll('~1', '/').replaceAll('~0', '~');
    if (cur === null || typeof cur !== 'object' || !(key in cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

function loadSpec(file) {
  if (!docs.has(file)) {
    const full = path.join(openapiDir, file);
    docs.set(file, existsSync(full) ? parse(readFileSync(full, 'utf8')) : undefined);
  }
  return docs.get(file);
}

function resolveRef(file, ref) {
  const [target, frag = ''] = ref.split('#');
  const doc = loadSpec(target ? path.normalize(target) : file);
  if (doc === undefined) return undefined;
  return pointer(doc, frag);
}

function walkRefs(node, file, at) {
  if (Array.isArray(node)) return node.forEach((n, i) => walkRefs(n, file, `${at}/${i}`));
  if (!node || typeof node !== 'object') return;
  if (typeof node.$ref === 'string' && resolveRef(file, node.$ref) === undefined) {
    fail(file, `unresolved $ref "${node.$ref}" at ${at || '/'}`);
  }
  for (const [k, v] of Object.entries(node)) walkRefs(v, file, `${at}/${k}`);
}

const deref = (file, obj) =>
  obj && typeof obj.$ref === 'string' ? (resolveRef(file, obj.$ref) ?? obj) : obj;

for (const file of specFiles) {
  let doc;
  try {
    doc = loadSpec(file);
  } catch (err) {
    fail(file, `YAML parse error: ${err.message}`);
    continue;
  }
  if (!doc || typeof doc !== 'object') {
    fail(file, 'empty document');
    continue;
  }
  if (!/^3\.1\.\d+$/.test(String(doc.openapi ?? '')))
    fail(file, `openapi must be 3.1.x (got ${doc.openapi})`);
  if (!doc.info?.title) fail(file, 'info.title is required');
  if (!doc.info?.version) fail(file, 'info.version is required');
  if (!doc.paths || typeof doc.paths !== 'object') fail(file, 'paths object is required');
  walkRefs(doc, file, '');

  const opIds = new Set();
  const ajv = newAjv();
  ajv.addKeyword({ keyword: 'example' });
  ajv.addKeyword({ keyword: 'discriminator' });
  ajv.addKeyword({ keyword: 'xml' });
  ajv.addKeyword({ keyword: 'externalDocs' });
  let ajvReady = true;
  try {
    ajv.addSchema({ ...doc, $id: 'openapi' });
  } catch (err) {
    ajvReady = false;
    fail(file, `cannot load document into JSON Schema validator: ${err.message}`);
  }

  for (const [p, rawItem] of Object.entries(doc.paths ?? {})) {
    const item = deref(file, rawItem) ?? {};
    const pathParams = [...p.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
    for (const method of METHODS.filter((m) => item[m])) {
      const op = item[method];
      const where = `${file} ${method.toUpperCase()} ${p}`;
      if (!op.operationId) fail(where, 'missing operationId');
      else if (opIds.has(op.operationId)) fail(where, `duplicate operationId "${op.operationId}"`);
      else opIds.add(op.operationId);
      if (!op.responses || Object.keys(op.responses).length === 0) fail(where, 'missing responses');
      const declared = [...(item.parameters ?? []), ...(op.parameters ?? [])]
        .map((x) => deref(file, x))
        .filter((x) => x?.in === 'path')
        .map((x) => x.name);
      for (const name of pathParams)
        if (!declared.includes(name)) fail(where, `path parameter {${name}} not declared`);

      for (const [status, rawRes] of Object.entries(op.responses ?? {})) {
        if (!rawRes || rawRes.$ref) continue; // shared responses are checked by walkRefs
        for (const [media, body] of Object.entries(rawRes.content ?? {})) {
          if (!body?.schema || !ajvReady) continue;
          const ptr = ['paths', p, method, 'responses', status, 'content', media, 'schema']
            .map((s) => String(s).replaceAll('~', '~0').replaceAll('/', '~1'))
            .join('/');
          try {
            if (!ajv.getSchema(`openapi#/${ptr}`)) fail(where, `response ${status} schema does not compile`);
          } catch (err) {
            fail(where, `response ${status} schema does not compile: ${err.message}`);
          }
        }
      }
    }
  }
  console.log(`openapi  ${file}: ${opIds.size} operations`);
}

if (specFiles.length === 0) console.warn('openapi  (no contracts/openapi/*.yaml files yet)');
if (process.argv.includes('--require-all')) {
  for (const svc of list(path.join(root, 'services'), /^[a-z-]+$/)) {
    if (!specFiles.includes(`${svc}.yaml`))
      fail(`contracts/openapi/${svc}.yaml`, 'missing contract for service');
  }
}

// ---------- Events ----------
const eventsDir = path.join(root, 'contracts/events');
const schemaFiles = list(eventsDir, /\.schema\.json$/);
const ajv = newAjv();
for (const f of schemaFiles) {
  try {
    const schema = JSON.parse(readFileSync(path.join(eventsDir, f), 'utf8'));
    if (schema.$id && schema.$id !== f) fail(f, `$id "${schema.$id}" must equal the file name`);
    ajv.addSchema(schema, f);
  } catch (err) {
    fail(f, `invalid JSON: ${err.message}`);
  }
}
for (const f of schemaFiles) {
  try {
    ajv.getSchema(f);
  } catch (err) {
    fail(f, `schema does not compile: ${err.message}`);
  }
}
console.log(`events   ${schemaFiles.length} schema files compiled`);

const catalogPath = path.join(root, 'docs/event-catalog.md');
if (existsSync(catalogPath)) {
  const catalog = readFileSync(catalogPath, 'utf8');
  const section = catalog.split(/^## Events\s*$/m)[1]?.split(/^## /m)[0] ?? '';
  const inCatalog = new Set([...section.matchAll(/^\|\s*`([A-Z][A-Za-z]+)`\s*\|/gm)].map((m) => m[1]));
  const withSchema = new Set(
    schemaFiles.map((f) => /^([A-Z][A-Za-z]+)\.v\d+\.schema\.json$/.exec(f)?.[1]).filter(Boolean),
  );
  for (const e of inCatalog) if (!withSchema.has(e)) fail('docs/event-catalog.md', `${e} has no schema file`);
  for (const e of withSchema)
    if (!inCatalog.has(e)) fail(`contracts/events`, `${e} is not listed in the event catalog`);
  if (!schemaFiles.includes('envelope.schema.json')) fail('contracts/events', 'envelope.schema.json missing');
  console.log(`catalog  ${inCatalog.size} events listed, ${withSchema.size} with schemas`);
}

if (errors.length) {
  console.error(`\n${errors.length} contract problem(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log('\ncontracts OK');
