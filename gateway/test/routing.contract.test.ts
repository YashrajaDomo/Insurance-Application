// Contract check: every /v1 path a service publishes in its OpenAPI contract is reachable through the gateway
// routing table (audit logs via /api/v1/audit/<service>), so no backend route is orphaned behind the BFF.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { resolveApiRoute, type Service } from '../src/routing.js';

const CONTRACTS: Record<Service, string> = {
  identity: 'identity-access',
  customer: 'customer-product',
  quote: 'quote-policy',
  claims: 'claims',
  payments: 'payments-billing',
  notification: 'notification-document',
  agents: 'ai-agents',
};

describe('gateway routing vs service contracts', () => {
  it.each(Object.entries(CONTRACTS))(
    '[AC-AUTHZ-01] every /v1 path of %s is routed to it',
    (service, file) => {
      const url = new URL(`../../contracts/openapi/${file}.yaml`, import.meta.url);
      const spec = parse(readFileSync(url, 'utf8')) as { paths: Record<string, unknown> };
      for (const path of Object.keys(spec.paths).filter((p) => p.startsWith('/v1/'))) {
        const concrete = path.replace(/\{[^}]+\}/g, 'x');
        const gatewayPath = path === '/v1/audit-logs' ? `/api/v1/audit/${service}` : `/api${concrete}`;
        expect(resolveApiRoute('GET', gatewayPath), path).toMatchObject({ service });
      }
    },
  );
});
