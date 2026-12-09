// Gateway routing table (docs/architecture.md#gateway-routing) and URL safety checks.
// Maps /api/v1/<prefix>/... to the owning service's /v1/<prefix>/... path.

export const SERVICES = [
  'identity',
  'customer',
  'quote',
  'claims',
  'payments',
  'notification',
  'agents',
] as const;
export type Service = (typeof SERVICES)[number];

/** First path segment after /api/v1/ -> owning service. */
export const ROUTES: Record<string, Service> = {
  registrations: 'identity',
  users: 'identity',
  agents: 'identity',
  me: 'identity',
  roles: 'identity',
  'security-events': 'identity',
  customers: 'customer',
  products: 'customer',
  quotes: 'quote',
  policies: 'quote',
  'underwriting-rules': 'quote',
  claims: 'claims',
  'claim-intakes': 'claims',
  'claim-assessments': 'claims',
  invoices: 'payments',
  payments: 'payments',
  refunds: 'payments',
  notifications: 'notification',
  'notification-preferences': 'notification',
  'notification-templates': 'notification',
  'notification-settings': 'notification',
  documents: 'notification',
  'knowledge-base': 'notification',
  assistant: 'notification',
  'policy-reviews': 'agents',
  'fraud-checks': 'agents',
  'account-assistant': 'agents',
  'ai-agents': 'agents',
};

/** Prefixes whose uploads may be up to 11 MiB (one 10 MiB file plus multipart framing). */
const UPLOAD_PREFIXES = new Set(['documents', 'knowledge-base']);
/** Prefixes that call the LLM and therefore get the longer AI upstream timeout. */
const SLOW_PREFIXES = new Set(['assistant', 'claim-intakes', 'account-assistant']);

export const MiB = 1024 * 1024;

export interface ApiRoute {
  service: Service;
  /** Path on the upstream service, e.g. /v1/claims/123. */
  upstreamPath: string;
  /** True for the audit fan-out route (admin only). */
  audit: boolean;
  /** Only POST /api/v1/registrations is reachable without authentication. */
  isPublic: boolean;
  /** Max request body bytes: 11 MiB for document uploads, 1 MiB elsewhere. */
  bodyLimit: number;
  /** True for routes that wait on the LLM (use AI_UPSTREAM_TIMEOUT_MS instead of UPSTREAM_TIMEOUT_MS). */
  slow: boolean;
}

/** Splits a raw request URL into path and query string (including the leading '?', or ''). */
export function splitUrl(rawUrl: string): { path: string; query: string } {
  const i = rawUrl.indexOf('?');
  return i === -1 ? { path: rawUrl, query: '' } : { path: rawUrl.slice(0, i), query: rawUrl.slice(i) };
}

/**
 * A path is safe when every segment uses plain URL characters only. This rejects
 * percent-encoding (so no %2e%2e, %2f, %5c tricks), backslashes, empty segments (//)
 * and '.' / '..' segments.
 */
export function isSafePath(path: string): boolean {
  if (!/^(\/[A-Za-z0-9._~:@-]+)+\/?$/.test(path)) return false;
  return path.split('/').every((s) => s !== '.' && s !== '..');
}

/** A query string is forwarded verbatim if it only contains printable ASCII without '#'. */
export function isSafeQuery(query: string): boolean {
  if (query === '') return true;
  if (!query.startsWith('?')) return false;
  return [...query.slice(1)].every((character) => {
    const code = character.charCodeAt(0);
    return code >= 0x21 && code <= 0x7e && character !== '#';
  });
}

function hasControlCharacters(value: string): boolean {
  return [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
}

/** Resolves /api/v1/... to an upstream route, or null when no service owns the path. */
export function resolveApiRoute(method: string, path: string): ApiRoute | null {
  const m = /^\/api\/v1\/([^/]+)(\/.*)?$/.exec(path);
  if (!m) return null;
  const first = m[1]!;
  const rest = m[2] ?? '';

  if (first === 'audit') {
    const a = /^\/([^/]+)\/?$/.exec(rest);
    const service = a?.[1] as Service | undefined;
    if (!service || !SERVICES.includes(service)) return null;
    return {
      service,
      upstreamPath: '/v1/audit-logs',
      audit: true,
      isPublic: false,
      bodyLimit: MiB,
      slow: false,
    };
  }

  if (!Object.hasOwn(ROUTES, first)) return null; // hasOwn: '/api/v1/constructor' must not match
  const service = ROUTES[first]!;
  return {
    service,
    upstreamPath: `/v1/${first}${rest}`,
    audit: false,
    isPublic: first === 'registrations' && rest === '' && method === 'POST',
    bodyLimit: UPLOAD_PREFIXES.has(first) ? 11 * MiB : MiB,
    slow: SLOW_PREFIXES.has(first),
  };
}

/** True when the URL is a same-origin relative path usable as a post-login redirect. */
export function isSafeReturnTo(value: string, publicBaseUrl: string): boolean {
  if (value.length > 2048) return false;
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  if (/[\\\s]/.test(value) || hasControlCharacters(value)) return false;
  try {
    return new URL(value, publicBaseUrl).origin === new URL(publicBaseUrl).origin;
  } catch {
    return false;
  }
}
