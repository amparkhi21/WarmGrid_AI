import { z } from 'zod';
import { idSchema, resourceTypeSchema } from '../models/entities';

export const alertCategorySchema = z.enum(['CRITICAL_SHELTER_RISK', 'HIGH_SHELTER_RISK', 'LOW_INVENTORY', 'OUT_OF_STOCK',
  'UNFULFILLED_REQUIREMENTS', 'PENDING_DONATION_RECEIPT', 'PENDING_ALLOCATION_APPROVAL', 'ALLOCATION_REVIEW_REQUIRED',
  'FAILED_DELIVERY', 'RETURNED_DELIVERY', 'DELIVERY_ATTENTION', 'WEATHER_WARNING', 'STALE_WEATHER', 'AI_ENGINE_UNAVAILABLE']);
export const severitySchema = z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);
const date = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);
const common = {
  resourceType: resourceTypeSchema.optional(), shelterId: idSchema.optional(), collectionCentreId: idSchema.optional(),
  startDate: date.optional(), endDate: date.optional(), period: z.enum(['7d', '30d', '90d']).optional(),
  groupBy: z.enum(['day', 'week', 'month']).default('day'), timeZone: z.literal('Asia/Kolkata').default('Asia/Kolkata'),
};
const validateDates = (q: { startDate?: string | undefined; endDate?: string | undefined; period?: string | undefined }) =>
  Boolean(q.startDate) === Boolean(q.endDate) && !(q.period && q.startDate);
export const dashboardQuerySchema = z.object({ ...common, limit: z.coerce.number().int().min(1).max(100).default(25), cursor: z.string().min(1).max(2048).optional() }).strict().refine(validateDates, 'Provide both dates or a period');
export const analyticsQuerySchema = z.object(common).strict().refine(validateDates, 'Provide both dates or a period');
export const alertsQuerySchema = z.object({ ...dashboardQuerySchema.shape, severity: severitySchema.optional(), category: alertCategorySchema.optional(), includeAI: z.enum(['true', 'false']).default('false').transform(v => v === 'true') }).strict().refine(validateDates, 'Provide both dates or a period');
export const aiDashboardQuerySchema = z.object({ shelterId: idSchema.optional(), forecastHours: z.coerce.number().pipe(z.union([z.literal(0), z.literal(24), z.literal(48)])).default(0) }).strict();
export type ReportQuery = z.infer<typeof dashboardQuerySchema>;
export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;
export type AlertQuery = z.infer<typeof alertsQuerySchema>;
