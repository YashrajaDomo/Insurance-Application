#!/usr/bin/env node
// Post-deploy smoke test. Retries each check until SMOKE_TIMEOUT_MS (default 60 s), exits 1 on failure.
// Base URLs (defaults match docker-compose.yml):
//   SMOKE_PUBLIC_URL   http://localhost:3000   frontend (nginx) = public origin / OIDC issuer
//   SMOKE_GATEWAY_URL  http://localhost:8080
//   SMOKE_<SERVICE>_URL e.g. SMOKE_CLAIMS_URL, default http://localhost:400x
//   SMOKE_SKIP_SERVICES=true  skip direct service checks (e.g. in Kubernetes, where services are internal)
const env = process.env;
const publicUrl = env.SMOKE_PUBLIC_URL ?? 'http://localhost:3000';
const gatewayUrl = env.SMOKE_GATEWAY_URL ?? 'http://localhost:8080';
const timeoutMs = Number(env.SMOKE_TIMEOUT_MS ?? 60_000);
const services = [
  ['identity-access', 4001],
  ['customer-product', 4002],
  ['quote-policy', 4003],
  ['claims', 4004],
  ['payments-billing', 4005],
  ['notification-document', 4006],
  ['ai-agents', 4007],
].map(([name, port]) => [
  name,
  env[`SMOKE_${name.split('-')[0].toUpperCase()}_URL`] ?? `http://localhost:${port}`,
]);

const results = [];

async function check(name, url, assert) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no attempt';
  for (;;) {
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
      const text = await res.text();
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
      const problem = assert(res, body);
      if (!problem) {
        results.push({ name, ok: true, detail: `${res.status}` });
        return;
      }
      last = problem;
    } catch (err) {
      last = err.cause?.code ?? err.message;
    }
    if (Date.now() > deadline) {
      results.push({ name, ok: false, detail: last });
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

const status = (want) => (res) => (res.status === want ? undefined : `expected ${want}, got ${res.status}`);

await check('gateway /health/live', `${gatewayUrl}/health/live`, status(200));
await check('gateway /health/dependencies', `${gatewayUrl}/health/dependencies`, status(200));
if (env.SMOKE_SKIP_SERVICES !== 'true') {
  for (const [name, url] of services)
    await check(`${name} /health/ready`, `${url}/health/ready`, status(200));
}
await check('OIDC discovery', `${gatewayUrl}/.well-known/openid-configuration`, (res, body) => {
  if (res.status !== 200) return `expected 200, got ${res.status}`;
  if (body?.issuer !== publicUrl) return `issuer is ${body?.issuer}, expected ${publicUrl}`;
  if (!body?.code_challenge_methods_supported?.includes('S256')) return 'PKCE S256 not advertised';
  return undefined;
});
await check('unauthenticated /api/v1/products => 401', `${gatewayUrl}/api/v1/products`, (res, body) => {
  if (res.status !== 401) return `expected 401, got ${res.status}`;
  if (!res.headers.get('content-type')?.includes('application/problem+json')) return 'not problem+json';
  if (!res.headers.get('x-correlation-id')) return 'missing x-correlation-id';
  return body?.code === 'UNAUTHENTICATED' ? undefined : `code is ${body?.code}`;
});
if (env.SMOKE_SKIP_FRONTEND !== 'true') {
  await check('frontend serves SPA with CSP', `${publicUrl}/`, (res) => {
    if (res.status !== 200) return `expected 200, got ${res.status}`;
    return res.headers.get('content-security-policy') ? undefined : 'missing Content-Security-Policy';
  });
  await check('frontend proxies /api => 401', `${publicUrl}/api/v1/products`, status(401));
}

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.detail})`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} smoke checks passed`);
process.exit(failed ? 1 : 0);
