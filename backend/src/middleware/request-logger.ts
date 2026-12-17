import { performance } from 'node:perf_hooks';
import type { RequestHandler } from 'express';
import type { Logger } from '../utils/logger';

export function requestLogger(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const startedAt = performance.now();
    res.once('finish', () => {
      // Deliberately omit URLs, queries, headers, bodies, IPs and error messages.
      logger.info('request_completed', {
        requestId: res.locals.requestId,
        method: req.method,
        statusCode: res.statusCode,
        durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      });
    });
    next();
  };
}
