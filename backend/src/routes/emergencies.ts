import type {AuthService} from '../auth/service';
import type {Environment} from '../config/env';
import {managementId,parseManagementInput as parse} from '../controllers/management-controller';
import {requireRoles} from '../middleware/auth';
import {createAuthRateLimiter} from '../middleware/rate-limit';
import type {EmergencyService} from '../services/emergency-service';
import {successResponse} from '../utils/api-response';
import {AppError} from '../utils/app-error';
import type {Logger} from '../utils/logger';
import * as v from '../validators/emergencies';
import {idempotencyKey} from './donations';
import {authenticatedRouter} from './management';

export function createEmergencyRouter(config:Environment,auth:AuthService,logger:Logger,service:EmergencyService){
  const router=authenticatedRouter({...config,AUTH_RATE_LIMIT_PER_MINUTE:config.EMERGENCY_READ_RATE_LIMIT_PER_MINUTE},auth,logger);router.use(requireRoles('NGO_ADMIN','SHELTER_MANAGER'));
  const writes=createAuthRateLimiter(config.EMERGENCY_RATE_LIMIT_PER_MINUTE);
  router.get('/',async(req,res)=>res.json(successResponse('Authorized emergencies retrieved',await service.list(req.auth!,parse(v.emergencyQuerySchema,req.query)))));
  router.post('/',requireRoles('SHELTER_MANAGER'),writes,async(req,res)=>{const result=await service.create(req.auth!,parse(v.createEmergencySchema,req.body),idempotencyKey(req));res.status(result.status).json(successResponse('SOS saved; NGO in-app notification is available',result.record))});
  router.get('/:id',async(req,res)=>res.json(successResponse('Emergency retrieved',await service.get(req.auth!,managementId(req)))));
  router.get('/:id/history',async(req,res)=>res.json(successResponse('Emergency history retrieved',await service.history(req.auth!,managementId(req)))));
  router.get('/:id/allocation-review',requireRoles('NGO_ADMIN'),async(req,res)=>{
    const controller=new AbortController(),abort=()=>controller.abort();req.once('aborted',abort);res.once('close',abort);
    try{const result=await service.allocationReview(req.auth!,managementId(req),res.locals.requestId,controller.signal);if(!res.destroyed)res.json(successResponse('Advisory emergency allocation review',result))}
    finally{req.off('aborted',abort);res.off('close',abort)}
  });
  for(const action of ['acknowledge','in-progress','resolve','cancel'] as const)router.patch('/:id/'+action,...(action==='cancel'?[]:[requireRoles('NGO_ADMIN')]),writes,async(req,res)=>{
    const result=await service.transition(req.auth!,managementId(req),action,parse(v.emergencyActionSchema,req.body),idempotencyKey(req));res.status(result.status).json(successResponse('Emergency status saved',result.record));
  });
  router.patch('/:id/reconcile-demand',requireRoles('NGO_ADMIN'),writes,async(req,res)=>{const result=await service.reconcile(req.auth!,managementId(req),parse(v.emergencyReconcileSchema,req.body),idempotencyKey(req));res.json(successResponse('Reconciliation recorded; shelter requirements were not changed',result.record))});
  router.patch('/:id/link-allocation',requireRoles('NGO_ADMIN'),writes,async(req,res)=>{const result=await service.link(req.auth!,managementId(req),parse(v.emergencyLinkSchema,req.body),idempotencyKey(req));res.json(successResponse('Allocation reference linked; no stock was moved',result.record))});
  return router;
}
