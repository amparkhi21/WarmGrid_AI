import { Router } from 'express';
import { z } from 'zod';
import type { Environment } from '../config/env';
import { AuthService } from '../auth/service';
import { demoIdentityIdSchema } from '../auth/demo-identities';
import { requireAuth, requireLocalRequest } from '../middleware/auth';
import { createAuthRateLimiter } from '../middleware/rate-limit';
import { successResponse } from '../utils/api-response';
import { AppError } from '../utils/app-error';
import type { Logger } from '../utils/logger';

export function createAuthRouter(config: Environment, logger: Logger, service = new AuthService(config)) {
  const router = Router();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' }); next(); });
  if (config.AUTH_MODE === 'demo') router.use(requireLocalRequest());
  if (config.AUTH_MODE === 'demo' && config.LOCAL_DEMO_AUTH_ENABLED && config.NODE_ENV === 'development') {
    router.post('/demo-login', createAuthRateLimiter(config.DEMO_LOGIN_RATE_LIMIT_PER_MINUTE), async (req, res) => {
      const parsed = z.object({ identityId: demoIdentityIdSchema }).strict().safeParse(req.body);
      if (!parsed.success) throw new AppError(400, 'INVALID_REQUEST', 'Select a predefined demo identity');
      const result = await service.demoLogin(parsed.data.identityId);
      logger.info('demo_login_succeeded', { requestId: res.locals.requestId, provider: 'demo' });
      res.json(successResponse('Demo authentication successful', result));
    });
  }
  const authenticated = [createAuthRateLimiter(config.AUTH_RATE_LIMIT_PER_MINUTE), requireAuth(service, logger)];
  router.get('/me', ...authenticated, (req, res) => {
    res.json(successResponse('Authenticated user profile', req.auth!.profile));
  });
  router.get('/permissions', ...authenticated, (req, res) => {
    res.json(successResponse('Effective permissions', { role: req.auth!.role, permissions: req.auth!.permissions }));
  });
  return router;
}
