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
  WARMALERT_ENABLED: z.enum(['true','false']).default('false').transform(value=>value==='true'),
  WARMALERT_TRACKING_SECRET: z.string().max(256).default(''),
  WARMALERT_RETENTION_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  WARMALERT_DUPLICATE_WINDOW_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
  WARMALERT_SUBMIT_RATE_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(8),
  WARMALERT_TRACK_RATE_PER_MINUTE: z.coerce.number().int().min(1).max(300).default(20),
  EMERGENCY_NOTIFICATIONS_ENABLED: z.enum(['true','false']).default('false').transform(value=>value==='true'),
  EMERGENCY_SNS_TOPIC_ARN: z.string().default('').refine(value=>value===''||/^arn:aws(?:-us-gov|-cn)?:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]+\.fifo$/.test(value),'Use a FIFO SNS topic ARN'),
  EMERGENCY_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(120).default(12),
  EMERGENCY_READ_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(12).max(6000).default(240),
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
  if(config.WARMALERT_ENABLED&&config.WARMALERT_TRACKING_SECRET.length<32)context.addIssue({code:'custom',path:['WARMALERT_TRACKING_SECRET'],message:'Enabled WarmAlert requires a persistent private tracking secret of at least 32 characters'});
  if(config.EMERGENCY_NOTIFICATIONS_ENABLED&&!config.EMERGENCY_SNS_TOPIC_ARN)context.addIssue({code:'custom',path:['EMERGENCY_SNS_TOPIC_ARN'],message:'An SNS FIFO topic is required when notifications are enabled'});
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
