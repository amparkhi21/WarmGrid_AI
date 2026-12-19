import {Router} from 'express';
import type {Environment} from '../config/env';
import type {AuthService} from '../auth/service';
import type {Logger} from '../utils/logger';
import {createAuthRateLimiter} from '../middleware/rate-limit';
import {authenticatedRouter} from './management';
import {requireRoles} from '../middleware/auth';
import {parseManagementInput as parse} from '../controllers/management-controller';
import {idempotencyKey} from './donations';
import {successResponse} from '../utils/api-response';
import {citizenActions,citizenActionInput,citizenSubmission,serviceAreaInput,trackingInput} from '../models/warmalert';
import type {WarmAlertService} from '../services/warmalert-service';
import {z} from 'zod';

export function createPublicWarmAlertRouter(config:Environment,service:WarmAlertService){
  const router=Router();router.use((_req,res,next)=>{res.set({'Cache-Control':'no-store',Pragma:'no-cache','Referrer-Policy':'no-referrer'});next()});
  router.post('/reports',createAuthRateLimiter(config.WARMALERT_SUBMIT_RATE_PER_HOUR,3600000),async(req,res)=>res.status(201).json(successResponse('WarmAlert received',await service.submit(parse(citizenSubmission,req.body),idempotencyKey(req)))));
  router.post('/track',createAuthRateLimiter(config.WARMALERT_TRACK_RATE_PER_MINUTE),async(req,res)=>{const b=parse(trackingInput,req.body);res.json(successResponse('Safe request status',await service.track(b.reference,b.trackingCode)))});
  return router;
}
export function createWarmAlertRouter(config:Environment,auth:AuthService,logger:Logger,service:WarmAlertService){
  const router=authenticatedRouter({...config,AUTH_RATE_LIMIT_PER_MINUTE:config.EMERGENCY_READ_RATE_LIMIT_PER_MINUTE},auth,logger);router.use(requireRoles('NGO_ADMIN','VOLUNTEER'));
  router.use((_req,res,next)=>{res.set({'Cache-Control':'no-store',Pragma:'no-cache'});next()});
  router.get('/reports',async(req,res)=>res.json(successResponse('Authorized citizen reports',await service.list(req.auth!))));
  router.get('/service-area',requireRoles('NGO_ADMIN'),async(req,res)=>res.json(successResponse('Confirmed service area',await service.coverage(req.auth!))));
  router.put('/service-area',requireRoles('NGO_ADMIN'),createAuthRateLimiter(10),async(req,res)=>{const{confirmed,...area}=parse(serviceAreaInput,req.body);res.json(successResponse('Service coverage confirmed',await service.configureCoverage(req.auth!,area)))});
  router.get('/volunteers',requireRoles('NGO_ADMIN'),async(req,res)=>res.json(successResponse('Eligible registered volunteers',await service.eligibleVolunteers(req.auth!))));
  const reference=z.string().regex(/^WA-\d{8}-[A-F0-9]{12}$/);
  router.get('/reports/:reference',async(req,res)=>res.json(successResponse('Authorized citizen report',await service.get(req.auth!,parse(reference,req.params.reference)))));
  for(const action of citizenActions)router.patch('/reports/:reference/'+action,createAuthRateLimiter(config.EMERGENCY_RATE_LIMIT_PER_MINUTE),async(req,res)=>res.json(successResponse('Citizen report updated',await service.act(req.auth!,parse(reference,req.params.reference),action,parse(citizenActionInput,req.body),idempotencyKey(req)))));
  return router;
}
