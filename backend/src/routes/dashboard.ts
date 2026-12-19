import { Router, type Request, type Response } from 'express';
import type { AuthService } from '../auth/service';
import type { Environment } from '../config/env';
import { parseManagementInput as parse } from '../controllers/management-controller';
import { requireRoles } from '../middleware/auth';
import { DashboardService, type AnalyticsSection } from '../services/dashboard-service';
import { successResponse } from '../utils/api-response';
import { AppError } from '../utils/app-error';
import type { Logger } from '../utils/logger';
import { aiDashboardQuerySchema, alertsQuerySchema, analyticsQuerySchema, dashboardQuerySchema } from '../validators/dashboard';
import { authenticatedRouter } from './management';

export function createDashboardRouter(config: Environment, auth: AuthService, logger: Logger, service: DashboardService) {
  const router = Router(), protectedRoutes = authenticatedRouter(config, auth, logger);
  let active = 0; const buckets = new Map<string, { count: number; until: number }>();
  protectedRoutes.use((req, res, next) => {
    const now = Date.now(); for (const [key, b] of buckets) if (b.until <= now) buckets.delete(key);
    const key = `${req.auth!.organizationId}:${req.auth!.userId}`;
    if (!buckets.has(key) && buckets.size >= 10000) return next(new AppError(429, 'RATE_LIMITED', 'Too many reporting requests'));
    const b = buckets.get(key) ?? { count: 0, until: now + 60000 }; buckets.set(key, b);
    if (++b.count > config.DASHBOARD_RATE_LIMIT_PER_MINUTE) { res.set('Retry-After', String(Math.ceil((b.until - now) / 1000))); return next(new AppError(429, 'RATE_LIMITED', 'Too many reporting requests')); }
    next();
  });
  const run = async (req: Request, res: Response, read: (ctx: { requestId: string; signal: AbortSignal }) => Promise<unknown>) => {
    if (active >= config.DASHBOARD_MAX_CONCURRENCY) throw new AppError(503, 'DASHBOARD_BUSY', 'Reporting service is busy'); active++;
    const disconnected = new AbortController(), deadline = AbortSignal.timeout(config.DASHBOARD_TIMEOUT_MS);
    const signal = AbortSignal.any([disconnected.signal, deadline]), abort = () => { if (!res.writableEnded) disconnected.abort(); };
    req.once('aborted', abort); res.once('close', abort);
    try {
      const result = await read({ requestId: res.locals.requestId, signal });
      if (deadline.aborted) throw new AppError(504, 'DASHBOARD_TIMEOUT', 'Reporting deadline exceeded');
      const json = JSON.stringify(successResponse('Read-only reporting data', result));
      if (Buffer.byteLength(json) > 2097152) throw new AppError(413, 'DASHBOARD_RESPONSE_TOO_LARGE', 'Narrow report filters or page size');
      if (!res.destroyed) res.type('application/json').send(json);
    } catch (error) { if (signal.aborted) throw new AppError(deadline.aborted ? 504 : 499, deadline.aborted ? 'DASHBOARD_TIMEOUT' : 'REPORT_CANCELLED', 'Reporting request ended before completion'); throw error; }
    finally { req.off('aborted', abort); res.off('close', abort); active--; }
  };
  protectedRoutes.get('/dashboard', (req, res) => run(req, res, ctx => service.dashboard(req.auth!, parse(dashboardQuerySchema, req.query), ctx)));
  protectedRoutes.get('/dashboard/activity', (req, res) => run(req, res, ctx => service.activity(req.auth!, parse(dashboardQuerySchema, req.query), ctx)));
  protectedRoutes.get('/dashboard/ai', requireRoles('NGO_ADMIN', 'SHELTER_MANAGER'), (req, res) => run(req, res, ctx => service.intelligence(req.auth!, parse(aiDashboardQuerySchema, req.query), ctx)));
  for (const section of ['overview', 'inventory', 'donations', 'deliveries', 'shelters', 'impact', 'trends'] satisfies AnalyticsSection[]) protectedRoutes.get(`/analytics/${section}`, requireRoles('NGO_ADMIN'), (req, res) => run(req, res, ctx => service.analytics(req.auth!, section, parse(analyticsQuerySchema, req.query), ctx)));
  protectedRoutes.get('/alerts', (req, res) => run(req, res, ctx => service.alerts(req.auth!, parse(alertsQuerySchema, req.query), ctx)));
  protectedRoutes.get('/alerts/summary', (req, res) => run(req, res, ctx => service.alerts(req.auth!, parse(alertsQuerySchema, req.query), ctx, true)));
  // Mount only known report paths: preserve middleware/limiter behavior of existing APIs.
  router.use((req, res, next) => /^\/(?:dashboard|analytics|alerts)(?:\/|$)/.test(req.path) ? protectedRoutes(req, res, next) : next());
  return router;
}
