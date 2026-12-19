import {z} from 'zod';
import {idSchema} from '../models/entities';
import {emergencyStatusSchema,emergencyTypeSchema} from '../models/emergency';

export const createEmergencySchema=z.object({shelterId:idSchema,emergencyType:emergencyTypeSchema,
  peopleAffected:z.number().int().min(1).max(1000000),additionalBlanketsRequested:z.number().int().min(0).max(1000000),
  description:z.string().trim().min(10).max(2000),confirmed:z.literal(true),
}).strict().refine(v=>v.emergencyType!=='BLANKET_SHORTAGE'||v.additionalBlanketsRequested>0,'Specify the requested blankets');
export const emergencyQuerySchema=z.object({status:emergencyStatusSchema.optional(),shelterId:idSchema.optional(),
  limit:z.coerce.number().int().min(1).max(100).default(25),cursor:z.string().min(1).max(4096).optional()}).strict();
export const emergencyActionSchema=z.object({version:z.number().int().positive(),reason:z.string().trim().max(2000).default('')}).strict();
export const emergencyLinkSchema=z.object({version:z.number().int().positive(),allocationId:idSchema}).strict();
export const emergencyReconcileSchema=z.object({version:z.number().int().positive(),requirementVersion:z.number().int().positive(),
  decision:z.enum(['REPRESENTED_IN_REQUIREMENTS','EXCLUDED_PENDING_UPDATE']),note:z.string().trim().min(10).max(1000)}).strict();
export type CreateEmergencyInput=z.infer<typeof createEmergencySchema>;
export type EmergencyQuery=z.infer<typeof emergencyQuerySchema>;
export type EmergencyActionInput=z.infer<typeof emergencyActionSchema>;
export type EmergencyLinkInput=z.infer<typeof emergencyLinkSchema>;
export type EmergencyReconcileInput=z.infer<typeof emergencyReconcileSchema>;
