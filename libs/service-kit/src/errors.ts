import { ZodError, type ZodType } from 'zod';

/**
 * Stable, documented error codes (see docs/api-guidelines.md#errors).
 * Clients branch on `code`, never on `title`/`detail` text.
 */
export const ErrorCodes = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_STATE_TRANSITION: 409,
  IDEMPOTENCY_KEY_REQUIRED: 400,
  IDEMPOTENCY_KEY_REUSED: 422,
  IDEMPOTENCY_REQUEST_IN_PROGRESS: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  RATE_LIMITED: 429,
  DEPENDENCY_UNAVAILABLE: 503,
  INTERNAL: 500,
} as const;

export type ErrorCode = keyof typeof ErrorCodes;

export interface FieldError {
  path: string;
  message: string;
}

export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly errors?: FieldError[],
  ) {
    super(message);
    this.status = ErrorCodes[code];
  }
}

export const notFound = (resource: string) => new AppError('NOT_FOUND', `${resource} not found`);
export const forbidden = (msg = 'You do not have permission to perform this action') =>
  new AppError('FORBIDDEN', msg);
export const conflict = (msg: string) => new AppError('CONFLICT', msg);
export const invalidTransition = (entity: string, from: string, to: string) =>
  new AppError('INVALID_STATE_TRANSITION', `${entity} cannot move from ${from} to ${to}`);

export function zodToFieldErrors(err: ZodError): FieldError[] {
  return err.issues.map((i) => ({ path: i.path.join('.') || '(root)', message: i.message }));
}

/** Validate untrusted input; throws a 400 VALIDATION_FAILED problem on failure. */
export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new AppError('VALIDATION_FAILED', 'Request validation failed', zodToFieldErrors(result.error));
  }
  return result.data;
}

/** RFC 9457 problem+json body. */
export interface Problem {
  type: string;
  title: string;
  status: number;
  code: ErrorCode;
  detail: string;
  correlationId: string;
  errors?: FieldError[];
}

export function toProblem(err: AppError, correlationId: string): Problem {
  return {
    type: `https://errors.insurance.local/${err.code.toLowerCase().replaceAll('_', '-')}`,
    title: err.code,
    status: err.status,
    code: err.code,
    detail: err.message,
    correlationId,
    ...(err.errors ? { errors: err.errors } : {}),
  };
}
