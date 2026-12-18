import { z } from 'zod';
import { idSchema, quantitySchema, resourceTypeSchema } from '../models/entities';
const version = quantitySchema.min(1);
export const deliveryActionSchema = z.object({ version, destinationRevision: version }).strict();
export const deliveryConfirmationSchema = deliveryActionSchema.extend({ confirm: z.boolean().default(false) }).strict();
export const deliveryFailureSchema = deliveryActionSchema.extend({ reason: z.string().trim().min(1).max(1000) }).strict();
export const deliveryReassignmentSchema = deliveryFailureSchema.extend({
  allocationVersion: version, shelterId: idSchema, requirementVersion: version,
}).strict();
export const availabilitySchema = z.object({ version, availability: z.enum(['AVAILABLE', 'OFFLINE']) }).strict();
export const deliveryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25), cursor: z.string().min(1).max(8192).optional(),
  shelterId: idSchema.optional(), collectionCentreId: idSchema.optional(), resourceType: resourceTypeSchema.optional(),
  status: z.enum(['PENDING', 'CLAIMED', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'FAILED', 'RETURNED', 'CANCELLED']).optional(),
}).strict();
export const volunteerQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).max(8192).optional(), availability: z.enum(['AVAILABLE', 'BUSY', 'OFFLINE']).optional() }).strict();
export type DeliveryAction = z.infer<typeof deliveryActionSchema>;
export type DeliveryConfirmation = z.infer<typeof deliveryConfirmationSchema>;
export type DeliveryReassignment = z.infer<typeof deliveryReassignmentSchema>;
export type DeliveryQuery = z.infer<typeof deliveryQuerySchema>;
export type VolunteerQuery = z.infer<typeof volunteerQuerySchema>;
