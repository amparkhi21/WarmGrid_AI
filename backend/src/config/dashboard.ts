import { z } from 'zod';

export const dashboardConfigurationSchema = z.object({
  DASHBOARD_MAX_RECORDS: z.coerce.number().int().min(100).max(20000).default(10000),
  DASHBOARD_TIMEOUT_MS: z.coerce.number().int().min(100).max(30000).default(8000),
  DASHBOARD_AI_TIMEOUT_MS: z.coerce.number().int().min(100).max(15000).default(5000),
  DASHBOARD_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(25).default(8),
  DASHBOARD_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(600).default(60),
  DASHBOARD_COLD_WARNING_C: z.coerce.number().min(-50).max(20).default(5),
});
