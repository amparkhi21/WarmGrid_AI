import {z} from 'zod';
import {idSchema,resourceTypeSchema} from './entities';
export const pickupStatuses=['REQUESTED','ACCEPTED','VOLUNTEER_ASSIGNED','ON_THE_WAY','COLLECTED','HANDOFF_PENDING','RECEIVED_AT_CENTRE','INSPECTED','COMPLETED','CANCELLED','REJECTED'] as const;
export type PickupStatus=typeof pickupStatuses[number];
export const pickupItem=z.object({resourceType:resourceTypeSchema,quantity:z.number().int().min(1).max(1000000),condition:z.enum(['NEW','GOOD','NEEDS_REVIEW'])}).strict();
export const createPickupInput=z.object({donorName:z.string().trim().min(2).max(100),contactNumber:z.string().trim().min(7).max(24).regex(/^\+?[0-9 ()-]+$/).refine(v=>{const n=v.replace(/\D/g,'').length;return n>=7&&n<=15}),
 address:z.string().trim().min(8).max(500),city:z.string().trim().min(2).max(100),landmark:z.string().trim().min(2).max(200),preferredAt:z.iso.datetime({offset:true}),
 items:z.array(pickupItem).min(1).max(6).refine(items=>new Set(items.map(i=>i.resourceType)).size===items.length,'Use one line per resource category'),instructions:z.string().trim().max(1000).default(''),confirmed:z.literal(true),
}).strict();
export type CreatePickupInput=z.infer<typeof createPickupInput>;
export const pickupActionInput=z.object({version:z.number().int().positive(),confirmed:z.literal(true),note:z.string().trim().max(1000).default(''),
 collectionCentreId:idSchema.optional(),volunteerId:idSchema.optional(),
 collected:z.array(z.object({resourceType:resourceTypeSchema,quantity:z.number().int().min(0).max(1000000)}).strict()).min(1).max(6).optional(),
 inspection:z.array(z.object({resourceType:resourceTypeSchema,collectedQuantity:z.number().int().min(0).max(1000000),acceptedQuantity:z.number().int().min(0).max(1000000),rejectedQuantity:z.number().int().min(0).max(1000000),rejectionReason:z.string().trim().max(500).default('')}).strict()).min(1).max(6).optional(),
}).strict();
export type PickupActionInput=z.infer<typeof pickupActionInput>;
export const pickupActions=['accept','reject','assign','claim','accept-assignment','on-the-way','collect','handoff','receive','inspect','cancel'] as const;
export type PickupAction=typeof pickupActions[number];
export interface Pickup {
 id:string;reference:string;organizationId:string;donorId:string;donorName:string;contactNumber:string;address:string;city:string;landmark:string;instructions:string;preferredAt:string;
 status:PickupStatus;version:number;createdAt:string;updatedAt:string;isDemo:boolean;
 items:z.infer<typeof pickupItem>[];collectionCentreId:string|null;collectionCentreName:string|null;
 volunteerId:string|null;volunteerUserId:string|null;volunteerName:string|null;assignmentAcceptedAt:string|null;
 collected:{resourceType:z.infer<typeof resourceTypeSchema>;quantity:number}[];
 inspection:NonNullable<PickupActionInput['inspection']>;donationIds:string[];
 history:{action:string;status:PickupStatus;at:string;actorId:string;note:string}[];
}
export const closedPickup=(status:PickupStatus)=>['COMPLETED','CANCELLED','REJECTED'].includes(status);
