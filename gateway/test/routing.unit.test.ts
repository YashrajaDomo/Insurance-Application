// Unit tests for the routing table, path/query safety and returnTo validation.
import { describe, expect, it } from 'vitest';
import { isSafePath, isSafeQuery, isSafeReturnTo, MiB, resolveApiRoute, splitUrl } from '../src/routing.js';

describe('resolveApiRoute', () => {
  it('[AC-AUTHZ-01] maps prefixes to services and keeps the rest of the path', () => {
    expect(resolveApiRoute('GET', '/api/v1/claims/1/notes')).toMatchObject({
      service: 'claims',
      upstreamPath: '/v1/claims/1/notes',
    });
    expect(resolveApiRoute('GET', '/api/v1/underwriting-rules')).toMatchObject({ service: 'quote' });
    expect(resolveApiRoute('GET', '/api/v1/notification-settings')).toMatchObject({
      service: 'notification',
    });
  });

  it('[AC-AUTHZ-01] only POST /api/v1/registrations is public', () => {
    expect(resolveApiRoute('POST', '/api/v1/registrations')!.isPublic).toBe(true);
    expect(resolveApiRoute('GET', '/api/v1/registrations')!.isPublic).toBe(false);
    expect(resolveApiRoute('POST', '/api/v1/registrations/x')!.isPublic).toBe(false);
    expect(resolveApiRoute('POST', '/api/v1/users')!.isPublic).toBe(false);
  });

  it('[AC-AUD-02] maps the audit fan-out and rejects unknown services', () => {
    expect(resolveApiRoute('GET', '/api/v1/audit/identity')).toMatchObject({
      service: 'identity',
      upstreamPath: '/v1/audit-logs',
      audit: true,
    });
    expect(resolveApiRoute('GET', '/api/v1/audit/gateway')).toBeNull();
    expect(resolveApiRoute('GET', '/api/v1/audit')).toBeNull();
  });

  it('[AC-DOC-03] allows 11 MiB bodies only for documents', () => {
    expect(resolveApiRoute('POST', '/api/v1/documents')!.bodyLimit).toBe(11 * MiB);
    expect(resolveApiRoute('POST', '/api/v1/claims')!.bodyLimit).toBe(MiB);
    expect(resolveApiRoute('POST', '/api/v1/knowledge-base/documents')!.bodyLimit).toBe(11 * MiB);
  });

  it('[AC-AI-01] routes the knowledge base and assistant to notification-document, assistant with the slow timeout', () => {
    expect(resolveApiRoute('POST', '/api/v1/assistant/ask')).toMatchObject({
      service: 'notification',
      upstreamPath: '/v1/assistant/ask',
      slow: true,
    });
    expect(resolveApiRoute('GET', '/api/v1/knowledge-base/documents')).toMatchObject({
      service: 'notification',
      slow: false,
    });
  });

  it('[AC-CLM-09] routes claim intakes (slow: AI follow-ups) and assessments to claims', () => {
    expect(resolveApiRoute('POST', '/api/v1/claim-intakes/x/check')).toMatchObject({
      service: 'claims',
      upstreamPath: '/v1/claim-intakes/x/check',
      slow: true,
    });
    expect(resolveApiRoute('GET', '/api/v1/claim-assessments')).toMatchObject({
      service: 'claims',
      slow: false,
    });
    expect(resolveApiRoute('GET', '/api/v1/claims/x/assessment')).toMatchObject({ service: 'claims' });
  });

  it('[AC-ERR-01] does not match prefixes partially or via Object prototype keys', () => {
    expect(resolveApiRoute('GET', '/api/v1/claimsx')).toBeNull();
    expect(resolveApiRoute('GET', '/api/v1/constructor')).toBeNull();
    expect(resolveApiRoute('GET', '/api/v1/__proto__')).toBeNull();
  });
});

describe('path and query safety', () => {
  it.each(['/api/v1/claims', '/api/v1/claims/0b6f-11/notes', '/.well-known/jwks.json', '/api/v1/claims/'])(
    '[AC-ERR-01] accepts %s',
    (p) => {
      expect(isSafePath(p)).toBe(true);
    },
  );
  it.each([
    '/api/v1/../x',
    '/api/v1/./x',
    '/api/v1/%2e%2e/x',
    '/api/v1/a%2fb',
    '/api/v1/a\\b',
    '/api//x',
    'api/v1',
    '/api/v1/a b',
  ])('[AC-ERR-01] rejects %s', (p) => {
    expect(isSafePath(p)).toBe(false);
  });
  it('[AC-ERR-01] splits and validates query strings', () => {
    expect(splitUrl('/a?b=1&c=%20')).toEqual({ path: '/a', query: '?b=1&c=%20' });
    expect(isSafeQuery('?b=1&c=%20')).toBe(true);
    expect(isSafeQuery('?a=b#frag')).toBe(false);
    expect(isSafeQuery('')).toBe(true);
  });
});

describe('isSafeReturnTo', () => {
  const base = 'http://localhost:3000';
  it.each(['/', '/claims?x=1', '/a/b#c'])('[AC-IAM-02] accepts %s', (v) =>
    expect(isSafeReturnTo(v, base)).toBe(true),
  );
  it.each(['//evil.com', '/\\evil.com', 'https://evil.com', 'evil', '/a\r\nb', `/${'a'.repeat(3000)}`])(
    '[AC-IAM-02] rejects %s',
    (v) => expect(isSafeReturnTo(v, base)).toBe(false),
  );
});
