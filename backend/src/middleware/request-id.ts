import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

const validRequestId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const requestId: RequestHandler = (req, res, next) => {
  const incoming = req.get('X-Request-ID');
  res.locals.requestId = incoming && validRequestId.test(incoming) ? incoming : randomUUID();
  res.setHeader('X-Request-ID', res.locals.requestId);
  next();
};
