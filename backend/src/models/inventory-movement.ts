import { z } from 'zod';
import { idSchema, quantitySchema, resourceTypeSchema } from './entities';

// New logical records share the existing table; legacy entity/seed registries stay intact.
export const inventoryMovementSchema = z.object({
  movementId: idSchema, organizationId: idSchema, centreId: idSchema, resourceType: resourceTypeSchema,
  movementType: z.enum(['DONATION_RECEIVED', 'STOCK_RESERVED', 'RESERVATION_RELEASED', 'PICKED_UP', 'DELIVERED', 'RETURNED', 'ADJUSTMENT']),
  quantity: quantitySchema.min(1), donationId: idSchema.optional(), allocationId: idSchema.optional(), deliveryId: idSchema.optional(), actorId: idSchema,
  timestamp: z.iso.datetime(), correlationId: z.string().min(1).max(128),
}).strict().superRefine((m, ctx) => {
  if (m.movementType === 'DONATION_RECEIVED' && !m.donationId) ctx.addIssue({ code: 'custom', message: 'Donation reference required' });
  if (['STOCK_RESERVED', 'RESERVATION_RELEASED'].includes(m.movementType) && !m.allocationId) ctx.addIssue({ code: 'custom', message: 'Allocation reference required' });
  if (['PICKED_UP', 'DELIVERED', 'RETURNED'].includes(m.movementType) && (!m.allocationId || !m.deliveryId)) ctx.addIssue({ code: 'custom', message: 'Delivery and allocation references required' });
});
export type InventoryMovement = z.infer<typeof inventoryMovementSchema>;
