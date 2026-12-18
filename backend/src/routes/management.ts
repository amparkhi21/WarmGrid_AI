import { Router } from 'express';
import type { Environment } from '../config/env';
import { AuthService } from '../auth/service';
import { requireAuth, requireLocalRequest, requireRoles } from '../middleware/auth';
import { createAuthRateLimiter } from '../middleware/rate-limit';
import { ManagementService } from '../services/management-service';
import { managementId, parseManagementInput as parse } from '../controllers/management-controller';
import { successResponse } from '../utils/api-response';
import type { Logger } from '../utils/logger';
import { createCentreSchema, createShelterSchema, listManagementSchema, patchCentreSchema, patchRequirementsSchema, patchShelterSchema } from '../validators/management';

export function authenticatedRouter(config: Environment, auth: AuthService, logger: Logger) {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  if (config.AUTH_MODE === 'demo') router.use(requireLocalRequest());
  router.use(createAuthRateLimiter(config.AUTH_RATE_LIMIT_PER_MINUTE), requireAuth(auth, logger));
  return router;
}
export function createShelterRouter(config: Environment, auth: AuthService, logger: Logger, service: ManagementService) {
  const router = authenticatedRouter(config, auth, logger);
  router.use(requireRoles('NGO_ADMIN', 'SHELTER_MANAGER'));
  router.get('/', async (req, res) => res.json(successResponse('Shelters retrieved', await service.listShelters(req.auth!, parse(listManagementSchema, req.query)))));
  router.post('/', requireRoles('NGO_ADMIN'), async (req, res) => {
    const result = await service.createShelter(req.auth!, parse(createShelterSchema, req.body));
    res.status(result.created ? 201 : 200).json(successResponse(result.created ? 'Shelter created' : 'Shelter creation already applied', result.record));
  });
  router.get('/:id', async (req, res) => res.json(successResponse('Shelter retrieved', await service.getShelter(req.auth!, managementId(req)))));
  router.patch('/:id', async (req, res) => res.json(successResponse('Shelter updated', await service.patchShelter(req.auth!, managementId(req), parse(patchShelterSchema, req.body)))));
  router.patch('/:id/requirements', async (req, res) => res.json(successResponse('Shelter requirements updated', await service.patchRequirements(req.auth!, managementId(req), parse(patchRequirementsSchema, req.body)))));
  router.get('/:id/shortages', async (req, res) => res.json(successResponse('Shelter shortages retrieved', await service.shortages(req.auth!, managementId(req)))));
  return router;
}
export function createCentreRouter(config: Environment, auth: AuthService, logger: Logger, service: ManagementService) {
  const router = authenticatedRouter(config, auth, logger);
  router.use(requireRoles('NGO_ADMIN'));
  router.get('/', async (req, res) => res.json(successResponse('Collection centres retrieved', await service.listCentres(req.auth!, parse(listManagementSchema, req.query)))));
  router.post('/', async (req, res) => {
    const result = await service.createCentre(req.auth!, parse(createCentreSchema, req.body));
    res.status(result.created ? 201 : 200).json(successResponse(result.created ? 'Collection centre created' : 'Collection centre creation already applied', result.record));
  });
  router.get('/:id', async (req, res) => res.json(successResponse('Collection centre retrieved', await service.getCentre(req.auth!, managementId(req)))));
  router.patch('/:id', async (req, res) => res.json(successResponse('Collection centre updated', await service.patchCentre(req.auth!, managementId(req), parse(patchCentreSchema, req.body)))));
  router.get('/:id/inventory', async (req, res) => res.json(successResponse('Collection centre inventory retrieved', await service.centreInventory(req.auth!, managementId(req)))));
  return router;
}
