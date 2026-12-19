import { z } from 'zod';
import { idSchema, quantitySchema, resourceTypeSchema, riskSchema } from '../models/entities';

const name = z.string().trim().min(1).max(200);
const address = z.string().trim().min(1).max(500);
const place = z.string().trim().min(1).max(100);
const status = z.enum(['ACTIVE', 'INACTIVE']);
export const versionSchema = quantitySchema.min(1);
const location = { name, address, city: place, state: place, lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), area: name.optional() };
const requirement = z.object({ resourceType: resourceTypeSchema,
  requiredQuantity: quantitySchema, availableQuantity: quantitySchema }).strict();
const uniqueResources = (items: { resourceType: string }[]) => new Set(items.map((r) => r.resourceType)).size === items.length;
const shelterDetails = { ...location, maxCapacity: quantitySchema.min(1), currentOccupancy: quantitySchema,
  vulnerablePopulation: quantitySchema.optional(), temp: z.number().min(-100).max(70).default(0), risk: riskSchema.default('Low'),
  status: status.default('ACTIVE'), assignedManagerId: idSchema.nullable().optional() };
export const createShelterSchema = z.object({ ...shelterDetails, id: idSchema.optional(),
  requirements: z.array(requirement).min(1).max(6).refine(uniqueResources, 'Duplicate resource types')
    .refine((items) => items.some(r => r.resourceType === 'BLANKET'), 'Explicit blanket quantities are required'),
}).strict().refine((r) => r.vulnerablePopulation === undefined || r.vulnerablePopulation <= r.currentOccupancy, 'Vulnerable population exceeds occupancy');
export const patchShelterSchema = z.object({ ...location, maxCapacity: quantitySchema.min(1), currentOccupancy: quantitySchema,
  vulnerablePopulation: quantitySchema, temp: z.number().min(-100).max(70), risk: riskSchema,
  status, assignedManagerId: idSchema.nullable(),
}).partial().extend({ version: versionSchema }).strict()
  .refine((r) => Object.keys(r).some((key) => key !== 'version'), 'At least one change is required');
const requirementPatch = z.object({ resourceType: resourceTypeSchema,
  requiredQuantity: quantitySchema.optional(), availableQuantity: quantitySchema.optional(),
}).strict().refine((r) => r.requiredQuantity !== undefined || r.availableQuantity !== undefined, 'A quantity is required');
export const patchRequirementsSchema = z.object({ version: versionSchema,
  requirements: z.array(requirementPatch).min(1).max(6).refine(uniqueResources, 'Duplicate resource types'),
}).strict();
export const createCentreSchema = z.object({ ...location, id: idSchema.optional(), status: status.default('ACTIVE') }).strict();
export const patchCentreSchema = z.object({ ...location, status }).partial().extend({ version: versionSchema }).strict()
  .refine((r) => Object.keys(r).some((key) => key !== 'version'), 'At least one change is required');
export const listManagementSchema = z.object({
  search: z.string().trim().min(1).max(200).optional(), city: place.optional(), state: place.optional(), status: status.optional(),
  risk: riskSchema.optional(), limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).max(8192).optional(),
}).strict();
export type CreateShelterInput = z.infer<typeof createShelterSchema>;
export type PatchShelterInput = z.infer<typeof patchShelterSchema>;
export type PatchRequirementsInput = z.infer<typeof patchRequirementsSchema>;
export type CreateCentreInput = z.infer<typeof createCentreSchema>;
export type PatchCentreInput = z.infer<typeof patchCentreSchema>;
export type ManagementQuery = z.infer<typeof listManagementSchema>;
