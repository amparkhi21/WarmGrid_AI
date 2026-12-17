import type { Request, RequestHandler } from 'express';
import { idSchema } from '../models/entities';
import { AppError } from '../utils/app-error';
import type { Logger } from '../utils/logger';
import { AuthService, assertScopes } from '../auth/service';
import type { AuthContext } from '../auth/types';
import type { Role } from '../auth/roles';

const unauthenticated = () => new AppError(401, 'UNAUTHORIZED', 'Authentication required');
export function requireLocalRequest(): RequestHandler {
  return (req, _res, next) => {
    const address = req.socket.remoteAddress;
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address ?? '')
      || !['localhost', '127.0.0.1', '[::1]', '::1'].includes(req.hostname)) {
      next(new AppError(403, 'FORBIDDEN', 'Access denied')); return;
    }
    next();
  };
}
export function requireAuth(service: AuthService, logger: Logger, scopes: readonly string[] = []): RequestHandler {
  return async (req, res, next) => {
    try {
      const authorization = req.get('Authorization');
      const occurrences = req.rawHeaders.filter((value, index) => index % 2 === 0 && value.toLowerCase() === 'authorization').length;
      if (!authorization || occurrences !== 1 || authorization.length > 8192
        || !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(authorization)) throw unauthenticated();
      const context = await service.authenticate(authorization.slice(7));
      assertScopes(context, scopes);
      req.auth = context;
      logger.info('authentication_succeeded', { requestId: res.locals.requestId, provider: context.provider });
      next();
    } catch (error) {
      logger.info('authentication_rejected', { requestId: res.locals.requestId,
        code: error instanceof AppError ? error.code : 'AUTHENTICATION_FAILED' });
      next(error);
    }
  };
}
export function requireRoles(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) return next(unauthenticated());
    if (!roles.includes(req.auth.role)) return next(new AppError(403, 'FORBIDDEN', 'Access denied'));
    next();
  };
}
export function requireOrganizationAccess(resolve: (req: Request) => unknown = (req) => req.params.organizationId): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) return next(unauthenticated());
    const target = idSchema.safeParse(resolve(req));
    if (!target.success) return next(new AppError(400, 'INVALID_REQUEST', 'Invalid organization identifier'));
    if (target.data !== req.auth.organizationId) return next(new AppError(403, 'FORBIDDEN', 'Access denied'));
    next();
  };
}
export interface OwnedResource { organizationId: string; ownerUserId: string }
export function requireResourceOwnership(
  load: (req: Request, context: AuthContext) => Promise<OwnedResource | undefined>,
  options: { allowOrganizationAdmins?: boolean } = {},
): RequestHandler {
  return async (req, res, next) => {
    if (!req.auth) return next(unauthenticated());
    try {
      const resource = await load(req, req.auth);
      if (!resource || resource.organizationId !== req.auth.organizationId
        || (resource.ownerUserId !== req.auth.userId && !(options.allowOrganizationAdmins && req.auth.role === 'NGO_ADMIN'))) {
        return next(new AppError(404, 'RESOURCE_UNAVAILABLE', 'Resource unavailable'));
      }
      res.locals.authorizedResource = resource;
      next();
    } catch (error) { next(error); }
  };
}
