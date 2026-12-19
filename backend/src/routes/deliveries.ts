import type { AuthService } from '../auth/service';
import type { Environment } from '../config/env';
import { managementId, parseManagementInput as parse } from '../controllers/management-controller';
import { requireRoles } from '../middleware/auth';
import type { DeliveryService } from '../services/delivery-service';
import { successResponse } from '../utils/api-response';
import type { Logger } from '../utils/logger';
import { availabilitySchema, deliveryActionSchema, deliveryConfirmationSchema, deliveryFailureSchema, deliveryQuerySchema, deliveryReassignmentSchema, volunteerQuerySchema } from '../validators/deliveries';
import { idempotencyKey } from './donations';
import { authenticatedRouter } from './management';

export function createDeliveryRouter(config: Environment, auth: AuthService, logger: Logger, service: DeliveryService) {
  const router = authenticatedRouter(config, auth, logger);
  router.use(requireRoles('NGO_ADMIN', 'VOLUNTEER', 'SHELTER_MANAGER'));
  for (const [path, mode] of [['/', 'all'], ['/available', 'available'], ['/review-required', 'review']] as const) {
    router.get(path, async (req, res) => res.json(successResponse('Deliveries retrieved', await service.list(req.auth!, parse(deliveryQuerySchema, req.query), mode))));
  }
  router.get('/:id', async (req, res) => res.json(successResponse('Delivery retrieved', await service.get(req.auth!, managementId(req)))));
  router.get('/:id/history', async (req, res) => res.json(successResponse('Delivery history retrieved', await service.history(req.auth!, managementId(req), parse(volunteerQuerySchema, req.query)))));
  router.get('/:id/alternatives', async (req, res) => res.json(successResponse('Alternative destinations retrieved', await service.alternatives(req.auth!, managementId(req), parse(volunteerQuerySchema, req.query)))));
  for (const action of ['claim', 'unclaim', 'pickup', 'start-transit', 'complete', 'fail', 'return', 'reassign'] as const) {
    const roles = action === 'reassign' ? ['NGO_ADMIN'] as const : action === 'complete' ? ['NGO_ADMIN', 'SHELTER_MANAGER', 'VOLUNTEER'] as const
      : action === 'pickup' || action === 'return' ? ['NGO_ADMIN', 'VOLUNTEER'] as const : ['VOLUNTEER'] as const;
    router.post(`/:id/${action}`, requireRoles(...roles), async (req, res) => {
      const body = action === 'reassign' ? parse(deliveryReassignmentSchema, req.body) : action === 'fail' ? parse(deliveryFailureSchema, req.body)
        : ['pickup', 'complete', 'return'].includes(action) ? parse(deliveryConfirmationSchema, req.body) : parse(deliveryActionSchema, req.body);
      const result = await service.perform(req.auth!, managementId(req), action, body, idempotencyKey(req), res.locals.requestId);
      res.status(result.status).json(successResponse('Delivery operation completed', result.record));
    });
  }
  return router;
}
export function createVolunteerRouter(config: Environment, auth: AuthService, logger: Logger, service: DeliveryService) {
  const router = authenticatedRouter(config, auth, logger);
  router.use(requireRoles('NGO_ADMIN', 'VOLUNTEER'));
  router.get('/', requireRoles('NGO_ADMIN'), async (req, res) => res.json(successResponse('Volunteers retrieved', await service.volunteers(req.auth!, parse(volunteerQuerySchema, req.query)))));
  router.get('/me', requireRoles('VOLUNTEER'), async (req, res) => res.json(successResponse('Volunteer retrieved', await service.volunteer(req.auth!))));
  router.patch('/me/availability', requireRoles('VOLUNTEER'), async (req, res) => {
    const result = await service.availability(req.auth!, parse(availabilitySchema, req.body), idempotencyKey(req), res.locals.requestId);
    res.status(result.status).json(successResponse('Volunteer availability updated', result.record));
  });
  router.get('/me/deliveries', requireRoles('VOLUNTEER'), async (req, res) => res.json(successResponse('Assigned deliveries retrieved', await service.list(req.auth!, parse(deliveryQuerySchema, req.query), 'mine'))));
  router.get('/me/history', requireRoles('VOLUNTEER'), async (req, res) => res.json(successResponse('Volunteer history retrieved', await service.history(req.auth!, undefined, parse(volunteerQuerySchema, req.query)))));
  router.get('/:id', async (req, res) => res.json(successResponse('Volunteer retrieved', await service.volunteer(req.auth!, managementId(req)))));
  return router;
}
