import type { Request, Response } from 'express';
import type { AuthService } from '../auth/service';
import type { Environment } from '../config/env';
import { parseManagementInput as parse } from '../controllers/management-controller';
import { requireRoles } from '../middleware/auth';
import { idSchema } from '../models/entities';
import { AIService } from '../services/ai-service';
import { successResponse } from '../utils/api-response';
import { AppError } from '../utils/app-error';
import type { Logger } from '../utils/logger';
import * as v from '../validators/ai';
import { idempotencyKey } from './donations';
import { authenticatedRouter } from './management';

export function createAIRouter(config: Environment, auth: AuthService, logger: Logger, service: AIService) {
  const router = authenticatedRouter(config, auth, logger);
  router.use(requireRoles('NGO_ADMIN', 'SHELTER_MANAGER'));
  const buckets = new Map<string, { count: number; until: number }>();
  router.use((req, res, next) => {
    const now = Date.now(); for (const [key, b] of buckets) if (b.until <= now) buckets.delete(key);
    const key = `${req.auth!.organizationId}:${req.auth!.userId}`;
    if (!buckets.has(key) && buckets.size >= 10000) return next(new AppError(429, 'RATE_LIMITED', 'Too many AI requests'));
    const bucket = buckets.get(key) ?? { count: 0, until: now + 60000 }; buckets.set(key, bucket);
    if (++bucket.count > config.AI_RATE_LIMIT_PER_MINUTE) { res.set('Retry-After', String(Math.ceil((bucket.until - now) / 1000))); return next(new AppError(429, 'RATE_LIMITED', 'Too many AI requests')); }
    next();
  });
  const admin = requireRoles('NGO_ADMIN');
  async function run(req: Request, res: Response, calculate: (context: { requestId: string; signal: AbortSignal }) => Promise<unknown>) {
    const controller = new AbortController(), abort = () => { if (!res.writableEnded) controller.abort(); };
    req.once('aborted', abort); res.once('close', abort);
    try { const data = await calculate({ requestId: res.locals.requestId, signal: controller.signal });
      if (!res.destroyed) res.json(successResponse('AI advisory result', data));
    } finally { req.off('aborted', abort); res.off('close', abort); }
  }
  const shelterId = (req: Request) => parse(idSchema, req.params.shelterId);
  router.get('/health', (req, res) => run(req, res, c => service.health(req.auth!, c)));
  router.get('/capabilities', (req, res) => run(req, res, c => service.capabilities(req.auth!, c)));
  router.get('/weather/shelters/:shelterId', (req, res) => run(req, res, c => { const q = parse(v.weatherQuery, req.query); return service.weather(req.auth!, [shelterId(req)], q.hours, q.current, false, c); }));
  router.post('/weather/batch', (req, res) => run(req, res, c => { const b = parse(v.batchAnalysis, req.body); return service.weather(req.auth!, b.shelterIds, b.hours, false, true, c); }));
  router.get('/risk/ranking', admin, (req, res) => run(req, res, c => service.risk(req.auth!, undefined, parse(v.analysisQuery, req.query).hours, 'ranking', c)));
  router.get('/risk/shelters/:shelterId', (req, res) => run(req, res, c => service.risk(req.auth!, [shelterId(req)], parse(v.analysisQuery, req.query).hours, 'single', c)));
  router.post('/risk/batch', (req, res) => run(req, res, c => { const b = parse(v.batchAnalysis, req.body); return service.risk(req.auth!, b.shelterIds, b.hours, 'batch', c); }));
  router.get('/demand/summary', admin, (req, res) => run(req, res, c => service.demand(req.auth!, undefined, parse(v.analysisQuery, req.query).forecastHours, 'summary', c)));
  router.get('/demand/shelters/:shelterId', (req, res) => run(req, res, c => service.demand(req.auth!, [shelterId(req)], parse(v.analysisQuery, req.query).forecastHours, 'single', c)));
  router.post('/demand/batch', (req, res) => run(req, res, c => { const b = parse(v.batchAnalysis, req.body); return service.demand(req.auth!, b.shelterIds, b.forecastHours, 'batch', c); }));
  router.post('/allocation/recommend', admin, (req, res) => run(req, res, c => service.allocation(req.auth!, parse(v.allocationOptions, req.body), c)));
  router.post('/allocation/compare', admin, (req, res) => run(req, res, c => service.compareAllocation(req.auth!, parse(v.allocationCompare, req.body).options, c)));
  router.post('/simulations/run', admin, (req, res) => run(req, res, c => service.simulate(req.auth!, parse(v.simulationRun, req.body), c)));
  router.post('/simulations/compare', admin, (req, res) => run(req, res, c => service.simulate(req.auth!, parse(v.simulationCompare, req.body), c)));
  router.post('/reallocation/recommend', admin, (req, res) => run(req, res, c => { const b = parse(v.reallocationOptions, req.body); return service.reallocate(req.auth!, [b.deliveryId], b.forecastHours, false, c); }));
  router.post('/reallocation/compare', admin, (req, res) => run(req, res, c => { const b = parse(v.reallocationCompare, req.body); return service.reallocate(req.auth!, b.deliveryIds, b.forecastHours, true, c); }));
  for (const feature of ['risk', 'demand'] as const) router.post(`/explain/${feature}`, (req, res) => run(req, res, c => service.explain(req.auth!, feature, parse(v.explainShelter, req.body), c)));
  router.post('/explain/allocation', admin, (req, res) => run(req, res, c => service.explain(req.auth!, 'allocation', parse(v.explainAllocation, req.body), c)));
  router.post('/explain/reallocation', admin, (req, res) => run(req, res, c => service.explain(req.auth!, 'reallocation', parse(v.explainReallocation, req.body), c)));
  router.post('/assistant/chat', (req, res) => run(req, res, c => service.assistant(req.auth!, parse(v.assistantInput, req.body), c)));
  router.post('/allocation/create-proposal', admin, async (req, res) => {
    const key = idempotencyKey(req); if (!key) throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Use the proposalKey returned with the recommendation');
    const result = await service.createProposal(req.auth!, parse(v.proposalInput, req.body).recommendationRef, key, { requestId: res.locals.requestId });
    res.status(result.status).json(successResponse('AI allocation proposed; NGO approval required', result.record));
  });
  return router;
}
