import { z } from 'zod';

export const authConfigurationSchema = z.object({
  AUTH_MODE: z.enum(['disabled', 'cognito', 'demo']).default('disabled'),
  LOCAL_DEMO_AUTH_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  DEMO_TOKEN_SIGNING_KEY: z.string().refine((value) => {
    const bytes = Buffer.from(value, 'base64');
    return bytes.length >= 32 && bytes.length <= 64 && bytes.toString('base64') === value;
  }, 'Use 32–64 random bytes encoded as base64').optional(),
  DEMO_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
  COGNITO_USER_POOL_ID: z.string().regex(/^[a-z]{2}(?:-[a-z0-9]+)+-\d+_[A-Za-z0-9]+$/).optional(),
  COGNITO_CLIENT_ID: z.string().regex(/^[a-z0-9]{1,128}$/).optional(),
  AUTH_REQUIRED_SCOPES: z.string().default('').transform((value) => value.trim() ? value.trim().split(/\s+/) : [])
    .pipe(z.array(z.string().regex(/^[\x21\x23-\x5B\x5D-\x7E]+$/)).max(20)),
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(6000).default(60),
  DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100).default(10),
});

export function validateAuthConfiguration(
  config: z.infer<typeof authConfigurationSchema> & { NODE_ENV: string; DYNAMODB_ENDPOINT?: string | undefined },
  addIssue: (field: string) => void,
  source: NodeJS.ProcessEnv,
) {
  if (config.AUTH_MODE === 'cognito') {
    if (!config.COGNITO_USER_POOL_ID) addIssue('COGNITO_USER_POOL_ID');
    if (!config.COGNITO_CLIENT_ID) addIssue('COGNITO_CLIENT_ID');
  }
  const deployed = Boolean(source.AWS_LAMBDA_FUNCTION_NAME || source.AWS_EXECUTION_ENV?.startsWith('AWS_Lambda'));
  if (config.AUTH_MODE === 'demo') {
    if (config.NODE_ENV !== 'development' || deployed) addIssue('AUTH_MODE');
    if (!config.LOCAL_DEMO_AUTH_ENABLED) addIssue('LOCAL_DEMO_AUTH_ENABLED');
    if (!config.DEMO_TOKEN_SIGNING_KEY) addIssue('DEMO_TOKEN_SIGNING_KEY');
    if (!config.DYNAMODB_ENDPOINT) addIssue('DYNAMODB_ENDPOINT');
  }
  if (config.AUTH_MODE !== 'demo' && (config.LOCAL_DEMO_AUTH_ENABLED || config.DEMO_TOKEN_SIGNING_KEY)) addIssue('LOCAL_DEMO_AUTH_ENABLED');
  if (config.NODE_ENV === 'production' && config.AUTH_MODE !== 'cognito') addIssue('AUTH_MODE');
}
