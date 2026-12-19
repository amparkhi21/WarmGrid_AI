import type {AuthService} from '../auth/service';
import type {Environment} from '../config/env';
import type {Logger} from '../utils/logger';
import type {PickupService} from '../services/pickup-service';
import {authenticatedRouter} from './management';
import {requireRoles} from '../middleware/auth';
import {createAuthRateLimiter} from '../middleware/rate-limit';
import {parseManagementInput as parse} from '../controllers/management-controller';
import {idSchema} from '../models/entities';
import {createPickupInput,pickupActions,pickupActionInput} from '../models/pickup';
import {idempotencyKey} from './donations';
import {successResponse} from '../utils/api-response';
export function createPickupRouter(config:Environment,auth:AuthService,logger:Logger,service:PickupService){
 const router=authenticatedRouter({...config,AUTH_RATE_LIMIT_PER_MINUTE:config.EMERGENCY_READ_RATE_LIMIT_PER_MINUTE},auth,logger);router.use(requireRoles('NGO_ADMIN','DONOR','VOLUNTEER'));router.use((_req,res,next)=>{res.set({'Cache-Control':'no-store',Pragma:'no-cache'});next()});const writes=createAuthRateLimiter(config.EMERGENCY_RATE_LIMIT_PER_MINUTE);
 router.get('/',async(req,res)=>res.json(successResponse('Authorized donation pickups',await service.list(req.auth!))));
 router.get('/directories',requireRoles('NGO_ADMIN'),async(req,res)=>res.json(successResponse('Eligible pickup coordination records',await service.directories(req.auth!))));
 router.post('/',requireRoles('DONOR'),writes,async(req,res)=>res.status(201).json(successResponse('Pickup requested; NGO acceptance is pending',await service.create(req.auth!,parse(createPickupInput,req.body),idempotencyKey(req)))));
 router.get('/:id',async(req,res)=>res.json(successResponse('Authorized pickup details',await service.get(req.auth!,parse(idSchema,req.params.id)))));
 for(const action of pickupActions)router.patch('/:id/'+action,writes,async(req,res)=>res.json(successResponse('Pickup status updated',await service.act(req.auth!,parse(idSchema,req.params.id),action,parse(pickupActionInput,req.body),idempotencyKey(req)))));
 return router;
}
