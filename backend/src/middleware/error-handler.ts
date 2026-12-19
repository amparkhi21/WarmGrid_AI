import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError } from '../utils/app-error';
import { errorResponse } from '../utils/api-response';
import type { Logger } from '../utils/logger';

export const notFound: RequestHandler = (_req, _res, next) => {
  next(new AppError(404, 'NOT_FOUND', 'Endpoint not found'));
};

function normalizeError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof URIError) return new AppError(400, 'INVALID_REQUEST', 'Invalid request path');
  if (typeof error === 'object' && error !== null && 'type' in error) {
    switch (error.type) {
      case 'entity.parse.failed': return new AppError(400, 'INVALID_JSON', 'Invalid JSON request body');
      case 'entity.too.large': return new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds the configured limit');
      case 'charset.unsupported':
      case 'encoding.unsupported': return new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported request body encoding');
      case 'request.aborted':
      case 'request.size.invalid': return new AppError(400, 'INVALID_REQUEST', 'Invalid request body');
    }
  }
  return new AppError(500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const normalized = normalizeError(error);
    if (normalized.statusCode === 401) res.set('WWW-Authenticate', 'Bearer');
    if (normalized.statusCode >= 500) {
      logger.error('request_failed', {
        requestId: res.locals.requestId,
        code: normalized.code,
        statusCode: normalized.statusCode,
      });
    }
    res.status(normalized.statusCode).json(errorResponse(
      normalized.message, normalized.code, res.locals.requestId,
    ));
  };
}
