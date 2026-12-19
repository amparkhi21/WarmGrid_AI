import { z } from 'zod';
import { idSchema, quantitySchema, resourceTypeSchema } from '../models/entities';

export const createAllocationSchema = z.object({
  shelterId: idSchema, collectionCentreId: idSchema, resourceType: resourceTypeSchema,
  quantity: z.number().int().min(1).max(1_000_000), priorityScore: z.number().min(0).max(100).default(0),
  explanation: z.string().trim().max(2000).default('Manual allocation proposal'),
}).strict();
export const approveAllocationSchema = z.object({
  version: quantitySchema.min(1), requirementVersion: quantitySchema.min(1),
  acknowledgeRequirementChange: z.boolean().default(false),
}).strict();
export const decideAllocationSchema = z.object({
  version: quantitySchema.min(1), reason: z.string().trim().min(1).max(1000),
}).strict();
export const allocationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25), cursor: z.string().min(1).max(8192).optional(),
  shelterId: idSchema.optional(), collectionCentreId: idSchema.optional(), resourceType: resourceTypeSchema.optional(),
  status: z.enum(['PROPOSED', 'APPROVED', 'RESERVED', 'REJECTED', 'CANCELLED', 'IN_TRANSIT', 'DELIVERED']).optional(),
  from: z.iso.datetime().optional(), to: z.iso.datetime().optional(),
}).strict().refine((q) => !q.from || !q.to || Date.parse(q.from) <= Date.parse(q.to), 'Invalid date range');
export type CreateAllocationInput = z.infer<typeof createAllocationSchema>;
export type ApproveAllocationInput = z.infer<typeof approveAllocationSchema>;
export type DecideAllocationInput = z.infer<typeof decideAllocationSchema>;
export type AllocationQuery = z.infer<typeof allocationQuerySchema>;
