// Environment variables specific to identity-access (the kit adds the shared base config).
import { z } from 'zod';
import type { BaseConfig } from '@insurance/service-kit';

export const configShape = {
  /** JSON array of {kid, privateKeyPem}; the first key signs, all are published in the JWKS. */
  OIDC_SIGNING_KEYS: z.string().optional(),
  OIDC_CLIENT_ID: z.string().min(1).default('insurance-bff'),
  /** Required in production. In other environments a random secret is generated if absent. */
  OIDC_CLIENT_SECRET: z.string().min(16).optional(),
  /** Comma separated exact-match allow-list of redirect URIs for the BFF client. */
  OIDC_REDIRECT_URIS: z.string().optional(),
  REGISTRATION_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
  LOGIN_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(30),
  SEED_ON_START: z.enum(['true', 'false']).default('false'),
  SEED_PASSWORD: z.string().optional(),
};

export type Config = BaseConfig & {
  OIDC_SIGNING_KEYS?: string | undefined;
  OIDC_CLIENT_ID: string;
  OIDC_CLIENT_SECRET?: string | undefined;
  OIDC_REDIRECT_URIS?: string | undefined;
  REGISTRATION_RATE_LIMIT_PER_MINUTE: number;
  LOGIN_RATE_LIMIT_PER_MINUTE: number;
  SEED_ON_START: 'true' | 'false';
  SEED_PASSWORD?: string | undefined;
};

/** Redirect URIs used when OIDC_REDIRECT_URIS is not set (non-production only). */
export const DEV_REDIRECT_URIS = [
  'http://localhost:3000/auth/callback',
  'http://localhost:8080/auth/callback',
];
