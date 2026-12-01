// Prometheus metrics for the gateway (one registry per app instance).
import client from 'prom-client';
import { ROUTES } from './routing.js';

export function createMetrics() {
  const registry = new client.Registry();
  registry.setDefaultLabels({ service: 'gateway' });
  client.collectDefaultMetrics({ register: registry });
  return {
    registry,
    httpDuration: new client.Histogram({
      name: 'http_server_request_duration_seconds',
      help: 'HTTP request duration by route group and status',
      labelNames: ['method', 'route_group', 'status'],
      buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10],
      registers: [registry],
    }),
    upstreamErrors: new client.Counter({
      name: 'gateway_upstream_errors_total',
      help: 'Upstream calls that failed (timeout, unreachable) or returned 5xx',
      labelNames: ['service', 'reason'],
      registers: [registry],
    }),
    authFailures: new client.Counter({
      name: 'security_auth_failures_total',
      help: 'Rejected authentication attempts (missing session, bad CSRF, failed login)',
      labelNames: ['reason'],
      registers: [registry],
    }),
    sessionRefreshes: new client.Counter({
      name: 'gateway_session_refreshes_total',
      help: 'Access-token refreshes performed for sessions',
      labelNames: ['outcome'],
      registers: [registry],
    }),
  };
}

export type Metrics = ReturnType<typeof createMetrics>;

/** Low-cardinality label for a request path. */
export function routeGroup(path: string): string {
  if (path.startsWith('/auth/')) return 'auth';
  if (path.startsWith('/oauth/') || path.startsWith('/.well-known/')) return 'oidc';
  if (path.startsWith('/health/')) return 'health';
  if (path === '/metrics') return 'metrics';
  const m = /^\/api\/v1\/([a-z-]+)/.exec(path);
  return m && (m[1] === 'audit' || Object.hasOwn(ROUTES, m[1]!)) ? `api:${m[1]}` : 'other';
}
