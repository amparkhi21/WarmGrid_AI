import { z } from 'zod';
import { idSchema, resourceTypeSchema } from '../models/entities';
import { ScenarioDefinitionSchema } from '../integrations/ai/contracts';

const ids = z.array(idSchema).min(1).max(25).refine(v => new Set(v).size === v.length, 'Duplicate identifiers');
const resources = z.array(resourceTypeSchema).min(1).max(6).refine(v => new Set(v).size === v.length, 'Duplicate resources');
export const weatherQuery = z.object({ hours: z.coerce.number().pipe(z.union([z.literal(24), z.literal(48)])).default(24), current: z.enum(['true', 'false']).default('false').transform(v => v === 'true') }).strict();
export const analysisQuery = z.object({ hours: z.coerce.number().pipe(z.union([z.literal(24), z.literal(48)])).default(24), forecastHours: z.coerce.number().pipe(z.union([z.literal(0), z.literal(24), z.literal(48)])).default(0) }).strict();
export const batchAnalysis = z.object({ shelterIds: ids, hours: z.union([z.literal(24), z.literal(48)]).default(24), forecastHours: z.union([z.literal(0), z.literal(24), z.literal(48)]).default(0) }).strict();
export const allocationOptions = z.object({ resourceTypes: resources.default(['BLANKET']), demandMode: z.enum(['CURRENT', 'PROJECTED']).default('CURRENT'), forecastHours: z.union([z.literal(24), z.literal(48)]).default(24) }).strict();
export const allocationCompare = z.object({ options: z.array(allocationOptions).min(2).max(3) }).strict();
export const simulationRun = allocationOptions.omit({ demandMode: true }).extend({ scenario: ScenarioDefinitionSchema }).strict();
export const simulationCompare = allocationOptions.omit({ demandMode: true }).extend({
  scenarios: z.array(ScenarioDefinitionSchema).min(1).max(5).refine(v => new Set(v.map(s => s.id)).size === v.length, 'Duplicate scenarios'),
  objective: z.enum(['MINIMIZE_UNMET_DEMAND', 'IMPROVE_CRITICAL_SHELTER_COVERAGE', 'IMPROVE_MINIMUM_SHELTER_COVERAGE']).optional(), objectiveResource: resourceTypeSchema.optional(),
}).strict();
export const reallocationOptions = z.object({ deliveryId: idSchema, forecastHours: z.union([z.literal(24), z.literal(48)]).default(24) }).strict();
export const reallocationCompare = z.object({ deliveryIds: ids, forecastHours: z.union([z.literal(24), z.literal(48)]).default(24) }).strict();
const language = z.enum(['en', 'hi', 'hinglish']).default('en');
export const explainShelter = z.object({ shelterId: idSchema, language, forecastHours: z.union([z.literal(0), z.literal(24), z.literal(48)]).default(0) }).strict();
export const explainAllocation = allocationOptions.extend({ language }).strict();
export const explainReallocation = reallocationOptions.extend({ language }).strict();
export const assistantInput = z.object({ question: z.string().trim().min(1).max(2000), language,
  shelterIds: ids.optional(), history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().trim().min(1).max(2000) }).strict()).max(6).default([]) }).strict();
export const proposalInput = z.object({ recommendationRef: z.string().min(1).max(8192) }).strict();
export type AllocationOptions = z.infer<typeof allocationOptions>;
