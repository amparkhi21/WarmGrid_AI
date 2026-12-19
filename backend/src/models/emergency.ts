import {z} from 'zod';
import {idSchema} from './entities';

export const emergencyTypeSchema = z.enum(['EXTREME_COLD','BLANKET_SHORTAGE','SUDDEN_POPULATION_INCREASE','OVERCROWDING','MEDICAL_ASSISTANCE','OTHER']);
export const emergencyStatusSchema = z.enum(['OPEN','ACKNOWLEDGED','IN_PROGRESS','RESOLVED','CANCELLED']);
export const activeEmergencyStatuses = ['OPEN','ACKNOWLEDGED','IN_PROGRESS'] as const;
export const emergencySchema = z.object({
  id:idSchema, organizationId:idSchema, shelterId:idSchema, requesterId:idSchema,
  shelterName:z.string().min(1).max(200),
  location:z.object({area:z.string(),address:z.string().nullable(),city:z.string().nullable(),state:z.string().nullable(),lat:z.number(),lng:z.number()}).strict(),
  emergencyType:emergencyTypeSchema, peopleAffected:z.number().int().min(1).max(1000000),
  additionalBlanketsRequested:z.number().int().min(0).max(1000000), description:z.string().trim().min(10).max(2000),
  status:emergencyStatusSchema, version:z.number().int().positive(), createdAt:z.iso.datetime(),updatedAt:z.iso.datetime(),
  acknowledgedAt:z.iso.datetime().nullable(), resolvedAt:z.iso.datetime().nullable(),cancelledAt:z.iso.datetime().nullable(),
  assignedAdministratorId:idSchema.nullable(),resolutionDetails:z.string().max(2000).nullable(),
  linkedAllocationIds:z.array(idSchema).max(20), linkedDeliveryIds:z.array(idSchema).max(50),
  reconciliation:z.object({decision:z.enum(['REPRESENTED_IN_REQUIREMENTS','EXCLUDED_PENDING_UPDATE']),requirementVersion:z.number().int().positive(),actorId:idSchema,timestamp:z.iso.datetime(),note:z.string().min(10).max(1000)}).strict().nullable(),
  outboxId:idSchema,isDemo:z.boolean(),
}).strict();
export type Emergency = z.infer<typeof emergencySchema>;
export const emergencyHistorySchema = z.object({
  id:idSchema,emergencyId:idSchema,organizationId:idSchema,actorId:idSchema,
  action:z.string().min(1).max(80),fromStatus:emergencyStatusSchema.nullable(),toStatus:emergencyStatusSchema,
  timestamp:z.iso.datetime(),note:z.string().max(2000),version:z.number().int().positive(),
}).strict();
export type EmergencyHistory = z.infer<typeof emergencyHistorySchema>;
export const outboxSchema = z.object({
  id:idSchema,organizationId:idSchema,emergencyId:idSchema,event:z.literal('EMERGENCY_OPENED'),
  status:z.enum(['DISABLED','PENDING','PROCESSING','RETRYING','SNS_ACCEPTED','FAILED']),
  attempts:z.number().int().nonnegative(),createdAt:z.iso.datetime(),updatedAt:z.iso.datetime(),nextAttemptAt:z.iso.datetime(),
  leaseOwner:z.string().nullable(),leaseUntil:z.iso.datetime().nullable(),snsMessageId:z.string().nullable(),
}).strict();
export type EmergencyOutbox = z.infer<typeof outboxSchema>;
