import { z } from 'zod';
import { assertLocalEndpoint } from './local-endpoint';
import { authConfigurationSchema, validateAuthConfiguration } from './auth';
import { aiConfigurationSchema, validateAIConfiguration } from './ai';
import { dashboardConfigurationSchema } from './dashboard';

const isOrigin = (value: string): boolean => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
  } catch {
    return false;
  }
};

const environmentSchema = z.object({
  ...authConfigurationSchema.shape,
  ...aiConfigurationSchema.shape,
  ...dashboardConfigurationSchema.shape,
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  CORS_ORIGINS: z.string()
    .default('http://localhost:5173,http://localhost:5174')
    .transform((value) => value.split(',').map((origin) => origin.trim()))
    .pipe(z.array(z.string().refine(isOrigin, 'Must be an exact HTTP(S) origin')).min(1)),
  JSON_BODY_LIMIT_BYTES: z.coerce.number().int().min(1).max(1048576).default(102400),
  LOG_LEVEL: z.enum(['info', 'error', 'silent']).default('info'),
  INVENTORY_LOW_STOCK_DEFAULT: z.coerce.number().int().min(0).max(1_000_000).optional(),
  INVENTORY_LOW_STOCK_OVERRIDES: z.string().transform((value, ctx) => {
    try {
      return z.record(z.string().regex(/^(?:[A-Za-z0-9_-]{1,128}:)?(?:BLANKET|JACKET|SWEATER|GLOVES|SOCKS|OTHER)$/),
        z.number().int().min(0).max(1_000_000)).parse(JSON.parse(value));
    } catch { ctx.addIssue({ code: 'custom', message: 'Invalid stock thresholds' }); return z.NEVER; }
  }).optional(),
  AWS_REGION: z.string().regex(/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/).default('ap-south-1'),
  DYNAMODB_TABLE_NAME: z.string().regex(/^[A-Za-z0-9_.-]{3,255}$/).default('warmgrid-local'),
  DYNAMODB_ENDPOINT: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.url().refine((value) => {
      try {
        assertLocalEndpoint(value);
        return true;
      } catch {
        return false;
      }
    }, 'Must be an HTTP loopback DynamoDB Local endpoint').optional(),
  ),
}).superRefine((config, context) => {
  if (config.NODE_ENV === 'production' && config.DYNAMODB_ENDPOINT) {
    context.addIssue({ code: 'custom', path: ['DYNAMODB_ENDPOINT'], message: 'Local endpoint is forbidden in production' });
  }
});

export type Environment = z.infer<typeof environmentSchema>;

export function loadEnvironment(source: NodeJS.ProcessEnv = process.env): Environment {
  const result = environmentSchema.safeParse(source);
  if (!result.success) {
    // Never include raw values: environment variables may contain secrets.
    const fields = [...new Set(result.error.issues.map((issue) => issue.path[0]))];
    throw new Error(`Invalid environment configuration: ${fields.join(', ')}`);
  }
  const authIssues: string[] = [];
  validateAuthConfiguration(result.data, (field) => authIssues.push(field), source);
  validateAIConfiguration(result.data, source, (field) => authIssues.push(field));
  if (authIssues.length) throw new Error(`Invalid environment configuration: ${[...new Set(authIssues)].join(', ')}`);
  return result.data;
}
