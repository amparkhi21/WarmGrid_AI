import type { AuthService } from '../auth/service';
import type { Environment } from '../config/env';
import { managementId, parseManagementInput as parse } from '../controllers/management-controller';
import { requireRoles } from '../middleware/auth';
import type { AllocationService } from '../services/allocation-service';
import { successResponse } from '../utils/api-response';
import type { Logger } from '../utils/logger';
import { allocationQuerySchema, approveAllocationSchema, createAllocationSchema, decideAllocationSchema } from '../validators/allocations';
import { idempotencyKey } from './donations';
import { authenticatedRouter } from './management';

export function createAllocationRouter(config: Environment, auth: AuthService, logger: Logger, service: AllocationService) {
  const router = authenticatedRouter(config, auth, logger);
  router.use(requireRoles('NGO_ADMIN', 'SHELTER_MANAGER'));
  router.get('/', async (req, res) => res.json(successResponse('Allocations retrieved', await service.list(req.auth!, parse(allocationQuerySchema, req.query)))));
  router.get('/review-required', async (req, res) => res.json(successResponse('Allocation reviews retrieved', await service.list(req.auth!, parse(allocationQuerySchema, req.query), true))));
  router.post('/', requireRoles('NGO_ADMIN'), async (req, res) => {
    const result = await service.propose(req.auth!, parse(createAllocationSchema, req.body), idempotencyKey(req), res.locals.requestId);
    res.status(result.status).json(successResponse('Allocation proposed', result.record));
  });
  router.get('/:id', async (req, res) => res.json(successResponse('Allocation retrieved', await service.get(req.auth!, managementId(req)))));
  router.get('/:id/validate', async (req, res) => res.json(successResponse('Allocation validation retrieved', await service.validate(req.auth!, managementId(req)))));
  router.post('/:id/approve', requireRoles('NGO_ADMIN'), async (req, res) => {
    const result = await service.approve(req.auth!, managementId(req), parse(approveAllocationSchema, req.body), idempotencyKey(req), res.locals.requestId);
    res.status(result.status).json(successResponse('Allocation approved', result.record));
  });
  for (const action of ['reject', 'cancel'] as const) router.post(`/:id/${action}`, requireRoles('NGO_ADMIN'), async (req, res) => {
    const result = await service.decide(req.auth!, managementId(req), action, parse(decideAllocationSchema, req.body), idempotencyKey(req), res.locals.requestId);
    res.status(result.status).json(successResponse(action === 'reject' ? 'Allocation rejected' : 'Allocation cancelled', result.record));
  });
  return router;
}
