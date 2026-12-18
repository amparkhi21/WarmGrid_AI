import { z } from 'zod';
import { storedRoleSchema } from '../auth/roles';

export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const quantitySchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const resourceTypeSchema = z.enum(['BLANKET', 'JACKET', 'SWEATER', 'GLOVES', 'SOCKS', 'OTHER']);
export const riskSchema = z.enum(['Critical', 'High', 'Moderate', 'Low']);
export const resourceRequirementSchema = z.object({
  resourceType: resourceTypeSchema, requiredQuantity: quantitySchema, availableQuantity: quantitySchema,
}).strict();
export const resourceRequirementsSchema = z.array(resourceRequirementSchema).max(6).superRefine((items, ctx) => {
  if (new Set(items.map((item) => item.resourceType)).size !== items.length) {
    ctx.addIssue({ code: 'custom', message: 'Duplicate resource types' });
  }
});
const managementFields = {
  address: z.string().trim().min(1).max(500).optional(),
  city: z.string().trim().min(1).max(100).optional(), state: z.string().trim().min(1).max(100).optional(),
  creationRequestHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
};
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
  ...managementFields,
  name: text, area: text, people: quantitySchema, needed: quantitySchema, received: quantitySchema,
  temp: z.number().min(-100).max(70), risk: riskSchema,
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), status: active,
  maxCapacity: quantitySchema.min(1).optional(), currentOccupancy: quantitySchema.optional(),
  vulnerablePopulation: quantitySchema.optional(), requirements: resourceRequirementsSchema.optional(),
  assignedManagerId: idSchema.nullable().optional(),
  requirementVersion: quantitySchema.min(1).optional(),
}).strict().superRefine((item, ctx) => {
  if (item.currentOccupancy !== undefined && item.currentOccupancy !== item.people) ctx.addIssue({ code: 'custom', message: 'Occupancy alias mismatch' });
  if ((item.vulnerablePopulation ?? 0) > (item.currentOccupancy ?? item.people)) ctx.addIssue({ code: 'custom', message: 'Vulnerable population exceeds occupancy' });
  const blankets = item.requirements?.find((r) => r.resourceType === 'BLANKET');
  if (blankets && (blankets.requiredQuantity !== item.needed || blankets.availableQuantity !== item.received)) ctx.addIssue({ code: 'custom', message: 'Blanket aliases mismatch' });
});
export const collectionCentreSchema = base.extend({
  ...managementFields,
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
  quantity: quantitySchema.min(1), status: z.enum(['PLEDGED', 'PENDING', 'RECEIVED', 'CANCELLED']),
  donorId: idSchema.optional(), notes: z.string().max(2000).optional(),
  receivedAt: z.iso.datetime().optional(), cancelledAt: z.iso.datetime().optional(), receivedBy: idSchema.optional(),
}).strict();
export const volunteerSchema = base.extend({
  name: text, userId: idSchema, status: z.enum(['AVAILABLE', 'BUSY', 'OFFLINE', 'INACTIVE']),
  activeDeliveryId: idSchema.optional(), custodyDeliveryId: idSchema.optional(),
  completedDeliveryCount: quantitySchema.optional(), availabilityAfterDelivery: z.enum(['AVAILABLE', 'OFFLINE']).optional(),
}).strict();
export const allocationSchema = base.extend({
  shelterId: idSchema, collectionCentreId: idSchema, inventoryId: idSchema,
  resourceType: resourceTypeSchema, quantity: quantitySchema.min(1),
  status: z.enum(['PROPOSED', 'APPROVED', 'REJECTED', 'RESERVED', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED']),
  priorityScore: z.number().min(0).max(100).optional(), recommendationSource: z.enum(['MANUAL', 'AI']).optional(),
  explanation: z.string().max(2000).optional(), createdBy: idSchema.optional(), approvedBy: idSchema.optional(),
  approvedAt: z.iso.datetime().optional(), rejectedAt: z.iso.datetime().optional(), rejectedBy: idSchema.optional(),
  rejectionReason: z.string().max(1000).optional(), cancelledAt: z.iso.datetime().optional(),
  cancellationReason: z.string().max(1000).optional(), cancelledBy: idSchema.optional(),
  requirementVersion: quantitySchema.min(1).optional(), inventoryVersion: quantitySchema.optional(), deliveryId: idSchema.optional(),
}).strict();
export const deliverySchema = base.extend({
  expectedArrivalAt: z.iso.datetime().optional(),
  shelterId: idSchema, allocationId: idSchema, collectionCentreId: idSchema,
  resourceType: resourceTypeSchema, quantity: quantitySchema.min(1), volunteerId: idSchema.optional(),
  status: z.enum(['Pending', 'In transit', 'Delivered', 'PENDING', 'CLAIMED', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED', 'FAILED', 'RETURNED']),
  destinationRevision: quantitySchema.min(1).optional(), originalShelterId: idSchema.optional(),
  claimedAt: z.iso.datetime().optional(), pickedUpAt: z.iso.datetime().optional(), transitStartedAt: z.iso.datetime().optional(),
  deliveredAt: z.iso.datetime().optional(), failedAt: z.iso.datetime().optional(), returnedAt: z.iso.datetime().optional(),
  failureReason: z.string().max(1000).optional(),
  pickupRequestedBy: idSchema.optional(), pickupRequestedAt: z.iso.datetime().optional(),
  completionRequestedBy: idSchema.optional(), completionRequestedAt: z.iso.datetime().optional(),
  returnRequestedBy: idSchema.optional(), returnRequestedAt: z.iso.datetime().optional(),
  custodyStatus: z.enum(['AT_CENTRE', 'WITH_VOLUNTEER', 'DELIVERED', 'RETURNED']).optional(),
  confirmedBy: idSchema.optional(),
}).strict();
export const auditLogSchema = base.extend({
  actorUserId: idSchema, action: text, targetType: idSchema, targetId: idSchema,
  status: z.enum(['RECORDED']),
  correlationId: z.string().max(128).optional(),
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
