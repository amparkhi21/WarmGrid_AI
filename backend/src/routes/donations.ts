import type { Request } from 'express';
import { z } from 'zod';
import type { Environment } from '../config/env';
import type { AuthService } from '../auth/service';
import { requireRoles } from '../middleware/auth';
import { authenticatedRouter } from './management';
import { managementId, parseManagementInput as parse } from '../controllers/management-controller';
import { successResponse } from '../utils/api-response';
import type { Logger } from '../utils/logger';
import { AppError } from '../utils/app-error';
import type { DonationService } from '../services/donation-service';
import { createDonationSchema, donationQuerySchema, emptyDonationActionSchema, idempotencyKeySchema, inventoryQuerySchema, movementQuerySchema } from '../validators/donations';

export function idempotencyKey(req: Request) {
  const occurrences = req.rawHeaders.filter((v, i) => i % 2 === 0 && v.toLowerCase() === 'idempotency-key').length;
  if (occurrences > 1) throw new AppError(400, 'INVALID_REQUEST', 'Invalid idempotency key');
  const value = req.get('Idempotency-Key');
  return value === undefined ? undefined : parse(idempotencyKeySchema, value);
}
export function createDonationRouter(config: Environment, auth: AuthService, logger: Logger, service: DonationService) {
  const router = authenticatedRouter(config, auth, logger);
  router.use(requireRoles('NGO_ADMIN', 'DONOR'));
  router.get('/', async (req, res) => res.json(successResponse('Donations retrieved', await service.list(req.auth!, parse(donationQuerySchema, req.query)))));
  router.post('/', async (req, res) => {
    const result = await service.create(req.auth!, parse(createDonationSchema, req.body), idempotencyKey(req), res.locals.requestId);
    res.status(result.status).json(successResponse('Donation registered', result.record));
  });
  router.get('/:id', async (req, res) => res.json(successResponse('Donation retrieved', await service.get(req.auth!, managementId(req)))));
  router.post('/:id/receive', requireRoles('NGO_ADMIN'), async (req, res) => {
    parse(emptyDonationActionSchema, req.body ?? {});
    const result = await service.receive(req.auth!, managementId(req), idempotencyKey(req), res.locals.requestId);
    res.status(result.status).json(successResponse('Donation received', result.record));
  });
  router.post('/:id/cancel', async (req, res) => {
    parse(emptyDonationActionSchema, req.body ?? {});
    res.json(successResponse('Donation cancelled', await service.cancel(req.auth!, managementId(req), res.locals.requestId)));
  });
  return router;
}
export function createInventoryRouter(config: Environment, auth: AuthService, logger: Logger, service: DonationService) {
  const router = authenticatedRouter(config, auth, logger);
  router.use(requireRoles('NGO_ADMIN'));
  router.get('/', async (req, res) => res.json(successResponse('Inventory retrieved', await service.inventory(req.auth!, parse(inventoryQuerySchema, req.query)))));
  router.get('/summary', async (req, res) => res.json(successResponse('Inventory summary retrieved', await service.summary(req.auth!, parse(inventoryQuerySchema, req.query)))));
  router.get('/transactions', async (req, res) => res.json(successResponse('Inventory movements retrieved', await service.movements(req.auth!, parse(movementQuerySchema, req.query)))));
  router.get('/low-stock', async (req, res) => res.json(successResponse('Low stock retrieved', await service.inventory(req.auth!, parse(inventoryQuerySchema, req.query), true))));
  return router;
}
export function createEligibleCentreRouter(config: Environment, auth: AuthService, logger: Logger, service: DonationService) {
  const router = authenticatedRouter(config, auth, logger);
  router.get('/', requireRoles('NGO_ADMIN', 'DONOR'), async (req, res) => {
    const query = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(25), cursor: z.string().min(1).max(8192).optional() }).strict(), req.query);
    res.json(successResponse('Eligible collection centres retrieved', await service.eligibleCentres(req.auth!, query)));
  });
  return router;
}
