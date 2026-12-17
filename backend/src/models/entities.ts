import { z } from 'zod';
import { storedRoleSchema } from '../auth/roles';

export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const quantitySchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const resourceTypeSchema = z.enum(['BLANKET', 'JACKET', 'SWEATER', 'GLOVES', 'SOCKS', 'OTHER']);
export const riskSchema = z.enum(['Critical', 'High', 'Moderate', 'Low']);
const text = z.string().trim().min(1).max(200);
const base = z.object({
  id: idSchema, organizationId: idSchema,
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
  version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  isDemo: z.boolean(), deletedAt: z.iso.datetime().optional(),
});
const active = z.enum(['ACTIVE', 'INACTIVE']);

export const organizationSchema = base.extend({
  name: text, status: active,
}).strict().refine((item) => item.id === item.organizationId, 'Organization ID must match its tenant ID');
export const userSchema = base.extend({
  name: text, email: z.email(), role: storedRoleSchema, status: active,
}).strict();
export const shelterSchema = base.extend({
  name: text, area: text, people: quantitySchema, needed: quantitySchema, received: quantitySchema,
  temp: z.number().min(-100).max(70), risk: riskSchema,
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), status: active,
}).strict();
export const collectionCentreSchema = base.extend({
  name: text, area: text, lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), status: active,
}).strict();
export const inventoryId = (centreId: string, resource: z.infer<typeof resourceTypeSchema>) => `${centreId}_${resource}`;
export const inventorySchema = base.extend({
  collectionCentreId: idSchema, resourceType: resourceTypeSchema, status: z.enum(['ACTIVE', 'FROZEN']),
  availableQuantity: quantitySchema, reservedQuantity: quantitySchema, inTransitQuantity: quantitySchema,
  receivedQuantity: quantitySchema, distributedQuantity: quantitySchema,
}).strict().superRefine((item, context) => {
  if (item.id !== inventoryId(item.collectionCentreId, item.resourceType)) {
    context.addIssue({ code: 'custom', path: ['id'], message: 'Inventory ID must be centre_resource' });
  }
  if (item.receivedQuantity !== item.availableQuantity + item.reservedQuantity + item.inTransitQuantity + item.distributedQuantity) {
    context.addIssue({ code: 'custom', path: ['receivedQuantity'], message: 'Inventory quantities must balance' });
  }
});
export const donationSchema = base.extend({
  donor: text, collectionCentreId: idSchema, resourceType: resourceTypeSchema,
  quantity: quantitySchema.min(1), status: z.enum(['PLEDGED', 'RECEIVED', 'CANCELLED']),
}).strict();
export const volunteerSchema = base.extend({
  name: text, userId: idSchema, status: z.enum(['AVAILABLE', 'BUSY', 'INACTIVE']),
}).strict();
export const allocationSchema = base.extend({
  shelterId: idSchema, collectionCentreId: idSchema, inventoryId: idSchema,
  resourceType: resourceTypeSchema, quantity: quantitySchema.min(1),
  status: z.enum(['RESERVED', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED']),
}).strict();
export const deliverySchema = base.extend({
  shelterId: idSchema, allocationId: idSchema, collectionCentreId: idSchema,
  resourceType: resourceTypeSchema, quantity: quantitySchema.min(1), volunteerId: idSchema.optional(),
  status: z.enum(['Pending', 'In transit', 'Delivered']),
}).strict();
export const auditLogSchema = base.extend({
  actorUserId: idSchema, action: text, targetType: idSchema, targetId: idSchema,
  status: z.enum(['RECORDED']),
}).strict();

export const entitySchemas = {
  Organization: organizationSchema, User: userSchema, Shelter: shelterSchema,
  CollectionCentre: collectionCentreSchema, Inventory: inventorySchema, Donation: donationSchema,
  Volunteer: volunteerSchema, Allocation: allocationSchema, Delivery: deliverySchema, AuditLog: auditLogSchema,
} as const;
export type EntityType = keyof typeof entitySchemas;
export type Entities = { [K in EntityType]: z.infer<(typeof entitySchemas)[K]> };
export type Organization = Entities['Organization'];
export type User = Entities['User'];
export type Shelter = Entities['Shelter'];
export type CollectionCentre = Entities['CollectionCentre'];
export type Inventory = Entities['Inventory'];
export type Donation = Entities['Donation'];
export type Volunteer = Entities['Volunteer'];
export type Allocation = Entities['Allocation'];
export type Delivery = Entities['Delivery'];
export type AuditLog = Entities['AuditLog'];
export type ResourceType = z.infer<typeof resourceTypeSchema>;

export function parseEntity<K extends EntityType>(type: K, value: unknown): Entities[K] {
  const parsed = entitySchemas[type].parse(value) as Entities[K];
  if (parsed.updatedAt < parsed.createdAt || (parsed.deletedAt && parsed.deletedAt < parsed.createdAt)) {
    throw new Error('Entity timestamps are inconsistent');
  }
  return parsed;
}
