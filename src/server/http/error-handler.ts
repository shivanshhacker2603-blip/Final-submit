import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ApiErrorBody } from '../../shared/schemas';
import { AppError } from '../errors';
import { logger } from '../logger';
import type { AppEnv } from './security';

/**
 * Maps every thrown error to the API's single error envelope (`ApiErrorBody`).
 * Known errors keep their code and status; anything else becomes a generic 500
 * with a correlation id so an internal message never reaches the reporter.
 */

function envelope(code: string, message: string, requestId: string, fields?: Record<string, string>): ApiErrorBody {
  return { error: { code, message, ...(fields ? { fields } : {}), requestId } };
}

export function handleError(error: Error, c: Context<AppEnv>): Response {
  const requestId = c.get('requestId') ?? 'unknown';

  if (error instanceof AppError) {
    return c.json(envelope(error.code, error.message, requestId, error.fields), error.status as ContentfulStatusCode);
  }

  if (error instanceof HTTPException) {
    return c.json(envelope('http_error', error.message || 'Request failed', requestId), error.status);
  }

  logger.error('unhandled_request_error', {
    requestId,
    path: c.req.path,
    method: c.req.method,
    reason: error instanceof Error ? error.message : 'unknown',
  });
  return c.json(
    envelope(
      'internal_error',
      'Something went wrong on our side. Your report was not saved — please retry.',
      requestId,
    ),
    500,
  );
}
