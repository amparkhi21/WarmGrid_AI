import { z } from 'zod';
import { idSchema, quantitySchema, resourceTypeSchema, riskSchema } from '../models/entities';
import { alertCategorySchema, severitySchema } from '../validators/dashboard';

export const completenessSchema = z.enum(['COMPLETE_WITHIN_SCOPE', 'PARTIAL', 'UNAVAILABLE']);
export const periodSchema = z.object({ start: z.iso.datetime(), endExclusive: z.iso.datetime(), timeZone: z.literal('Asia/Kolkata'), groupBy: z.enum(['day', 'week', 'month']), currentPeriodPartial: z.boolean() }).strict();
export const reportMetadataSchema = z.object({ generatedAt: z.iso.datetime(), readStartedAt: z.iso.datetime(), readCompletedAt: z.iso.datetime(),
  freshness: z.literal('CURRENT_MULTI_READ'), transactional: z.literal(false), period: periodSchema, dataCompleteness: completenessSchema, warnings: z.array(z.string()), isDemo: z.boolean(),
}).strict();
export const metricSchema = z.object({ value: z.number().finite().nullable(), numerator: z.number().finite().nullable(), denominator: z.number().finite().nullable(), unit: z.enum(['PERCENT', 'RECORDED_CATEGORY_COUNT', 'MILLISECONDS']),
  basis: z.string(), reason: z.string().nullable(), completeness: completenessSchema, excludedCount: quantitySchema,
}).strict();
export type ReportMetric = z.infer<typeof metricSchema>;
export const inventoryTotalsSchema = z.object({ received: quantitySchema, available: quantitySchema, reserved: quantitySchema, inTransit: quantitySchema, distributed: quantitySchema }).strict();
export const inventoryReportSchema = z.object({ available: z.boolean(), reason: z.string().nullable(), totals: inventoryTotalsSchema.nullable(),
  freelyAvailable: quantitySchema.nullable(),
  byResource: z.array(z.object({ resourceType: resourceTypeSchema, unit: z.literal('RECORDED_CATEGORY_COUNT'), totals: inventoryTotalsSchema, bucketCount: quantitySchema, distributionRate: metricSchema }).strict()),
  buckets: z.array(z.object({ inventoryId: idSchema, centreId: idSchema, resourceType: resourceTypeSchema, status: z.enum(['ACTIVE', 'FROZEN']), version: quantitySchema,
    totals: inventoryTotalsSchema, lowStockThreshold: quantitySchema, lowStock: z.boolean() }).strict()),
}).strict();
export type InventoryReport = z.infer<typeof inventoryReportSchema>;
export const resourceImpactSchema = z.object({ resourceType: resourceTypeSchema, unit: z.literal('RECORDED_CATEGORY_COUNT'), required: quantitySchema, fulfilled: quantitySchema,
  confirmedIncoming: quantitySchema, physicalShortage: quantitySchema, outstandingDemand: quantitySchema, missingShelterCount: quantitySchema,
  fulfilment: metricSchema, shelterCoverage: metricSchema,
}).strict();
export const impactReportSchema = z.object({ resources: z.array(resourceImpactSchema), distributed: inventoryReportSchema, deliverySuccessRate: metricSchema,
  averageDeliveryDuration: metricSchema, donationReceiptRate: metricSchema,
}).strict();
export const chartSchema = z.object({ id: z.string(), title: z.string(), basis: z.string(), unit: z.string(), labels: z.array(z.string()),
  series: z.array(z.object({ name: z.string(), resourceType: resourceTypeSchema.nullable(), values: z.array(z.number().finite().nullable()), knownValues: z.array(z.number().finite()).nullable() }).strict()),
  period: periodSchema.nullable(), completeness: completenessSchema, warnings: z.array(z.string()),
}).strict().refine(c => c.series.every(s => s.values.length === c.labels.length && (s.knownValues === null || s.knownValues.length === c.labels.length)), 'Chart series must align with labels');
export type ReportChart = z.infer<typeof chartSchema>;
export const countsSchema = z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9]*$/), quantitySchema);
export const entityReferenceSchema = z.object({ type: z.enum(['Shelter', 'CollectionCentre', 'Inventory', 'Donation', 'Allocation', 'Delivery', 'Volunteer', 'AIService']), id: z.string().min(1).max(160) }).strict();
export const alertSchema = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), category: alertCategorySchema, severity: severitySchema, title: z.string(), description: z.string(),
  entity: entityReferenceSchema, resourceType: resourceTypeSchema.nullable(), nextAction: z.object({ label: z.string(), href: z.string() }).strict(),
  occurredAt: z.iso.datetime({ offset: true }).nullable(), sourceUpdatedAt: z.iso.datetime({ offset: true }).nullable(), evaluatedAt: z.iso.datetime(), dataSource: z.enum(['DATABASE', 'AI_ENGINE', 'CONFIGURATION']),
  freshness: z.enum(['CURRENT_MULTI_READ', 'STALE', 'UNKNOWN']),
}).strict();
export type DashboardAlert = z.infer<typeof alertSchema>;
export const activitySchema = z.object({ id: z.string(), action: z.string(), description: z.string(), entity: entityReferenceSchema, occurredAt: z.iso.datetime(),
  source: z.enum(['AUDIT_LOG', 'DELIVERY_HISTORY', 'INVENTORY_MOVEMENT']), resourceType: resourceTypeSchema.nullable(), quantity: quantitySchema.nullable(),
}).strict();
export type DashboardActivity = z.infer<typeof activitySchema>;
export const pageSchema = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), totalCount: quantitySchema, nextCursor: z.string().nullable() }).strict();
const shortage = z.object({ resourceType: resourceTypeSchema, requiredQuantity: quantitySchema, availableQuantity: quantitySchema, confirmedIncomingQuantity: quantitySchema,
  physicalShortage: quantitySchema, netUnmetDemand: quantitySchema, commitmentConsistent: z.boolean() }).strict();
export const shelterCardSchema = z.object({ id: idSchema, name: z.string(), area: z.string(), people: quantitySchema, needed: quantitySchema, received: quantitySchema,
  temp: z.number(), risk: riskSchema, lat: z.number(), lng: z.number(), status: z.enum(['ACTIVE', 'INACTIVE']), version: quantitySchema, requirementVersion: quantitySchema,
  riskSource: z.literal('STORED_UNVERIFIED'), temperatureSource: z.literal('STORED_UNVERIFIED'), requirements: z.array(shortage), missingResources: z.array(resourceTypeSchema),
  incomingDeliveryCount: quantitySchema, completedDeliveryCount: quantitySchema, reviewRequired: z.boolean(),
}).strict();
export type ShelterCard = z.infer<typeof shelterCardSchema>;
export const locationSchema = z.object({ id: idSchema, name: z.string(), lat: z.number(), lng: z.number(), address: z.string().nullable() }).strict();
export const deliveryCardSchema = z.object({ deliveryId: idSchema, shelterId: idSchema, centreId: idSchema, shelter: z.string(), centre: z.string(),
  status: z.enum(['PENDING', 'CLAIMED', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'FAILED', 'RETURNED', 'CANCELLED']), resourceType: resourceTypeSchema, quantity: quantitySchema,
  version: quantitySchema, destinationRevision: quantitySchema, reviewRequired: z.boolean(), eligible: z.boolean(), nextActions: z.array(z.string()),
  pickup: locationSchema.nullable(), destination: locationSchema.nullable(), custodyStatus: z.string().nullable(), updatedAt: z.iso.datetime(),
}).strict();
export type DeliveryCard = z.infer<typeof deliveryCardSchema>;
export const donationCardSchema = z.object({ id: idSchema, collectionCentreId: idSchema, resourceType: resourceTypeSchema, quantity: quantitySchema, status: z.enum(['PLEDGED', 'PENDING', 'RECEIVED', 'CANCELLED']),
  createdAt: z.iso.datetime(), receivedAt: z.iso.datetime().nullable(), cancelledAt: z.iso.datetime().nullable(), version: quantitySchema,
}).strict();
export const donationSummarySchema = z.object({ counts: countsSchema, receivedByResource: z.array(z.object({ resourceType: resourceTypeSchema, quantity: quantitySchema, unit: z.literal('RECORDED_CATEGORY_COUNT') }).strict()) }).strict();
export const overviewSchema = z.object({ shelters: countsSchema, collectionCentres: countsSchema, inventory: inventoryReportSchema, donations: donationSummarySchema, volunteers: countsSchema,
  allocations: countsSchema, deliveries: countsSchema, impact: impactReportSchema,
}).strict();
const aiIndicatorSchema = z.object({ status: z.enum(['DISABLED', 'NOT_REQUESTED']), endpoint: z.literal('/api/v1/dashboard/ai').nullable() }).strict();
const common = { metadata: reportMetadataSchema, alerts: z.array(alertSchema), activity: z.array(activitySchema) };
export const dashboardResponseSchema = z.discriminatedUnion('role', [
  z.object({ ...common, role: z.literal('NGO_ADMIN'), summary: overviewSchema, charts: z.array(chartSchema), records: pageSchema(shelterCardSchema), ai: aiIndicatorSchema }).strict(),
  z.object({ ...common, role: z.literal('SHELTER_MANAGER'), summary: z.object({ shelters: countsSchema, deliveries: countsSchema }).strict(), records: pageSchema(shelterCardSchema),
    deliveries: z.object({ items: z.array(deliveryCardSchema), totalCount: quantitySchema, hasMore: z.boolean(), directoryEndpoint: z.literal('/api/v1/deliveries') }).strict(), charts: z.array(chartSchema), ai: aiIndicatorSchema }).strict(),
  z.object({ ...common, role: z.literal('VOLUNTEER'), profile: z.object({ id: idSchema, name: z.string(), availability: z.enum(['AVAILABLE', 'BUSY', 'OFFLINE']), version: quantitySchema,
    activeDeliveryId: idSchema.nullable(), custodyDeliveryId: idSchema.nullable() }).strict(), summary: countsSchema, records: pageSchema(deliveryCardSchema),
    opportunities: z.array(deliveryCardSchema), opportunitiesTotalCount: quantitySchema, historyEndpoint: z.literal('/api/v1/dashboard/activity') }).strict(),
  z.object({ ...common, role: z.literal('DONOR'), profile: z.object({ id: idSchema, name: z.string() }).strict(), summary: donationSummarySchema, records: pageSchema(donationCardSchema),
    eligibleCentres: z.object({ items: z.array(locationSchema.extend({ area: z.string() })), totalCount: quantitySchema, directoryEndpoint: z.literal('/api/v1/collection-centres/eligible') }).strict(),
    attribution: z.literal('DONOR_TO_SHELTER_NOT_RECORDED') }).strict(),
]);
export const aiRiskCardSchema = z.object({ shelterId: idSchema, riskScore: z.number().nullable(), riskLevel: riskSchema.nullable(), provisional: z.boolean(), manualReviewRequired: z.boolean(), calculatedAt: z.string(), dataQuality: z.string(),
  dataQualityIssues: z.array(z.object({ code: z.string(), message: z.string() }).strict()).optional(),
  weather: z.object({ source: z.string(), observedAt: z.string(), expiresAt: z.string(), isStale: z.boolean(), isCached: z.boolean(), currentTemperature: z.number().nullable(), forecastHours: z.number().nullable(), coverageComplete: z.boolean().nullable() }).strict().nullable(),
}).strict();
export const aiDemandCardSchema = z.object({ shelterId: idSchema, forecastHours: z.number(), calculatedAt: z.string(), assumptions: z.array(z.string()), manualReviewRequired: z.boolean(),
  resources: z.array(z.object({ resourceType: resourceTypeSchema, currentRequired: quantitySchema.nullable(), availableQuantity: quantitySchema.nullable(), confirmedIncoming: quantitySchema.nullable(), currentNetDemand: quantitySchema.nullable(), projectedNetDemand: quantitySchema.nullable() }).strict()),
}).strict();
export const intelligenceSchema = z.object({ availability: z.enum(['AVAILABLE', 'PARTIAL', 'UNAVAILABLE', 'DISABLED', 'NO_DATA']), checkedAt: z.iso.datetime(),
  risks: z.array(aiRiskCardSchema), priorityRanking: z.array(z.object({ position: quantitySchema, shelterId: idSchema, explanation: z.string() }).strict()),
  riskDistribution: countsSchema, demands: z.array(aiDemandCardSchema), warnings: z.array(z.string()), failures: z.array(z.object({ operation: z.string(), code: z.string() }).strict()),
  suggestedNextActions: z.array(z.object({ action: z.string(), href: z.string() }).strict()), advisoryOnly: z.literal(true), grantsExecutionPermission: z.literal(false),
}).strict();
export type DashboardIntelligence = z.infer<typeof intelligenceSchema>;
export const aiDashboardResponseSchema = z.object({ metadata: reportMetadataSchema, result: intelligenceSchema, alerts: z.array(alertSchema) }).strict();
export const analyticsResponseSchema = z.object({ metadata: reportMetadataSchema, result: z.union([overviewSchema, inventoryReportSchema, donationSummarySchema,
  z.object({ counts: countsSchema, successRate: metricSchema, averageDuration: metricSchema }).strict(),
  z.object({ shelters: z.array(shelterCardSchema), resources: z.array(resourceImpactSchema) }).strict(), impactReportSchema,
  z.object({ historicalInventory: metricSchema }).strict()]), charts: z.array(chartSchema) }).strict();
export const activityResponseSchema = z.object({ metadata: reportMetadataSchema, ...pageSchema(activitySchema).shape }).strict();
export const alertSummarySchema = z.object({ total: quantitySchema, bySeverity: z.record(severitySchema, quantitySchema), byCategory: z.record(alertCategorySchema, quantitySchema) }).strict();
export const alertsResponseSchema = z.object({ metadata: reportMetadataSchema, ...pageSchema(alertSchema).shape, summary: alertSummarySchema, ai: intelligenceSchema.nullable() }).strict();
export const alertsSummaryResponseSchema = z.object({ metadata: reportMetadataSchema, summary: alertSummarySchema, ai: intelligenceSchema.nullable() }).strict();
