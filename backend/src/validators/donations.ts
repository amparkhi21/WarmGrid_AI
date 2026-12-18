import { z } from 'zod';
import { idSchema, resourceTypeSchema } from '../models/entities';

export const MAX_DONATION_QUANTITY = 1_000_000;
export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
export const createDonationSchema = z.object({
  collectionCentreId: idSchema, resourceType: resourceTypeSchema,
  quantity: z.number().int().min(1).max(MAX_DONATION_QUANTITY), notes: z.string().trim().max(2000).optional(),
  // Only administrators may select a verified, active tenant-local donor.
  donorId: idSchema.optional(),
}).strict();
export const emptyDonationActionSchema = z.object({}).strict();
const page = {
  limit: z.coerce.number().int().min(1).max(100).default(25), cursor: z.string().min(1).max(8192).optional(),
};
const filters = { collectionCentreId: idSchema.optional(), resourceType: resourceTypeSchema.optional() };
const dates = { from: z.iso.datetime().optional(), to: z.iso.datetime().optional() };
export const donationQuerySchema = z.object({ ...page, ...filters, ...dates,
  status: z.enum(['PENDING', 'PLEDGED', 'RECEIVED', 'CANCELLED']).optional(),
}).strict().refine((q) => !q.from || !q.to || Date.parse(q.from) <= Date.parse(q.to), 'Invalid date range');
const booleanQuery = z.enum(['true', 'false']).transform((v) => v === 'true').optional();
export const inventoryQuerySchema = z.object({ ...page, ...filters,
  availability: z.enum(['AVAILABLE', 'OUT_OF_STOCK']).optional(), lowStock: booleanQuery,
}).strict();
export const movementQuerySchema = z.object({ ...page, ...filters, ...dates, donationId: idSchema.optional(), allocationId: idSchema.optional(), deliveryId: idSchema.optional(),
  movementType: z.enum(['DONATION_RECEIVED', 'STOCK_RESERVED', 'RESERVATION_RELEASED', 'PICKED_UP', 'DELIVERED', 'RETURNED', 'ADJUSTMENT']).optional(),
}).strict().refine((q) => !q.from || !q.to || Date.parse(q.from) <= Date.parse(q.to), 'Invalid date range');
export type CreateDonationInput = z.infer<typeof createDonationSchema>;
export type DonationQuery = z.infer<typeof donationQuerySchema>;
export type InventoryQuery = z.infer<typeof inventoryQuerySchema>;
export type MovementQuery = z.infer<typeof movementQuerySchema>;
