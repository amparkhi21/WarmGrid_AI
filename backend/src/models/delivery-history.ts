import { z } from 'zod';
import { idSchema, quantitySchema } from './entities';
export const deliveryHistorySchema = z.object({
  eventId: idSchema, deliveryId: idSchema, allocationId: idSchema, organizationId: idSchema,
  event: z.string().min(1).max(100), actorId: idSchema, volunteerId: idSchema.optional(),
  fromStatus: z.string().max(30), toStatus: z.string().max(30),
  shelterId: idSchema, previousShelterId: idSchema.optional(), destinationRevision: quantitySchema.min(1),
  timestamp: z.iso.datetime(), correlationId: z.string().min(1).max(128), reason: z.string().max(1000).optional(),
}).strict();
export type DeliveryHistory = z.infer<typeof deliveryHistorySchema>;
