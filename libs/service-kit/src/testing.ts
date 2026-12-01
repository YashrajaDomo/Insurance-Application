/**
 * Test helpers. Never imported by production code paths.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet, type JWK } from 'jose';
import { createTokenVerifier, type Role, type TokenVerifier } from './auth.js';
import type { EventEnvelope } from './events.js';

export const TEST_ISSUER = 'http://identity.test';
export const TEST_AUDIENCE = 'insurance-api';
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export interface TestAuth {
  verifier: TokenVerifier;
  jwks: { keys: JWK[] };
  token(
    user: { userId: string; role: Role; email?: string },
    opts?: { expiresIn?: string; audience?: string },
  ): Promise<string>;
}

/** Local RS256 key pair standing in for identity-access in single-service tests. */
export async function createTestAuth(): Promise<TestAuth> {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const jwks = { keys: [jwk] };
  return {
    jwks,
    verifier: createTokenVerifier({
      issuer: TEST_ISSUER,
      audience: TEST_AUDIENCE,
      keySet: createLocalJWKSet(jwks),
    }),
    token: (user, opts) =>
      new SignJWT({ role: user.role, token_use: 'access', ...(user.email ? { email: user.email } : {}) })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setSubject(user.userId)
        .setIssuer(TEST_ISSUER)
        .setAudience(opts?.audience ?? TEST_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime(opts?.expiresIn ?? '5m')
        .sign(privateKey),
  };
}

/** Base env for booting a service in-process against PGlite + the in-memory bus. */
export function testEnv(service: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    SERVICE_NAME: service,
    NODE_ENV: 'test',
    PORT: '0',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'pglite:memory',
    EVENT_BUS_URL: 'memory',
    OIDC_ISSUER: TEST_ISSUER,
    OIDC_AUDIENCE: TEST_AUDIENCE,
    OUTBOX_POLL_MS: '20',
    ...extra,
  };
}

let ajvPromise: Promise<{ validate: (schemaId: string, data: unknown) => string[] }> | undefined;

/** Validates an event against contracts/events/<Type>.v<schemaVersion>.schema.json. */
export async function eventContractErrors(event: EventEnvelope): Promise<string[]> {
  ajvPromise ??= (async () => {
    const { Ajv2020 } = await import('ajv/dist/2020.js');
    const formats = await import('ajv-formats');
    const addFormats = formats.default as unknown as (a: InstanceType<typeof Ajv2020>) => void;
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    addFormats(ajv);
    const dir = path.join(REPO_ROOT, 'contracts', 'events');
    const { readdirSync } = await import('node:fs');
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.schema.json'))) {
      ajv.addSchema(JSON.parse(readFileSync(path.join(dir, f), 'utf8')), f);
    }
    return {
      validate(schemaId: string, data: unknown) {
        const v = ajv.getSchema(schemaId);
        if (!v) return [`no contract schema ${schemaId}`];
        return v(data)
          ? []
          : (v.errors ?? []).map(
              (e: { instancePath: string; message?: string }) => `${e.instancePath} ${e.message}`,
            );
      },
    };
  })();
  const ajv = await ajvPromise;
  return [
    ...ajv.validate('envelope.schema.json', event),
    ...ajv.validate(`${event.eventType}.v${event.schemaVersion}.schema.json`, event.payload),
  ];
}

interface OpenApiDoc {
  paths: Record<
    string,
    Record<string, { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> }>
  >;
}
const openApiCache = new Map<
  string,
  Promise<{ doc: OpenApiDoc; ajv: InstanceType<typeof import('ajv/dist/2020.js').Ajv2020> }>
>();

/**
 * Contract check for HTTP responses: validates `body` against the response schema that
 * contracts/openapi/<service>.yaml declares for (method, path template, status).
 * Returns a list of errors (empty = conforms). Undeclared status codes are errors.
 */
export async function openApiResponseErrors(
  service: string,
  method: string,
  pathTemplate: string,
  status: number,
  body: unknown,
): Promise<string[]> {
  if (!openApiCache.has(service)) {
    openApiCache.set(
      service,
      (async () => {
        const { parse } = await import('yaml');
        const { Ajv2020 } = await import('ajv/dist/2020.js');
        const formats = await import('ajv-formats');
        const doc = parse(
          readFileSync(path.join(REPO_ROOT, 'contracts', 'openapi', `${service}.yaml`), 'utf8'),
        ) as OpenApiDoc;
        const ajv = new Ajv2020({ allErrors: true, strict: false });
        (formats.default as unknown as (a: unknown) => void)(ajv);
        ajv.addKeyword({ keyword: 'example' });
        ajv.addKeyword({ keyword: 'discriminator' });
        ajv.addSchema({ ...(doc as object), $id: 'openapi' } as object);
        return { doc, ajv };
      })(),
    );
  }
  const { doc, ajv } = await openApiCache.get(service)!;
  const op = doc.paths[pathTemplate]?.[method.toLowerCase()];
  if (!op) return [`operation ${method.toUpperCase()} ${pathTemplate} not declared in ${service}.yaml`];
  const res =
    op.responses?.[String(status)] ?? op.responses?.[`${String(status)[0]}XX`] ?? op.responses?.['default'];
  if (!res) return [`status ${status} not declared for ${method.toUpperCase()} ${pathTemplate}`];
  const content = res.content ?? {};
  const media =
    content['application/json'] ?? content['application/problem+json'] ?? Object.values(content)[0];
  if (!media?.schema) return body === undefined || body === '' || body === null ? [] : [];
  const pointer = `openapi#/paths/${pathTemplate.replaceAll('~', '~0').replaceAll('/', '~1')}/${method.toLowerCase()}/responses/${
    op.responses?.[String(status)]
      ? status
      : op.responses?.[`${String(status)[0]}XX`]
        ? `${String(status)[0]}XX`
        : 'default'
  }/content/${(content['application/json'] ? 'application/json' : content['application/problem+json'] ? 'application/problem+json' : Object.keys(content)[0]!).replaceAll('/', '~1')}/schema`;
  const validate = ajv.getSchema(pointer);
  if (!validate) return [`cannot compile schema at ${pointer}`];
  return validate(body)
    ? []
    : (validate.errors ?? []).map(
        (e: { instancePath: string; message?: string }) => `${e.instancePath} ${e.message}`,
      );
}
