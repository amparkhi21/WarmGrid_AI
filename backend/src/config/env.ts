import { z } from 'zod';

const isOrigin = (value: string): boolean => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
  } catch {
    return false;
  }
};

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  CORS_ORIGINS: z.string()
    .default('http://localhost:5173,http://localhost:5174')
    .transform((value) => value.split(',').map((origin) => origin.trim()))
    .pipe(z.array(z.string().refine(isOrigin, 'Must be an exact HTTP(S) origin')).min(1)),
  JSON_BODY_LIMIT_BYTES: z.coerce.number().int().min(1).max(1048576).default(102400),
  LOG_LEVEL: z.enum(['info', 'error', 'silent']).default('info'),
  AWS_REGION: z.string().regex(/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/).default('ap-south-1'),
  DYNAMODB_ENDPOINT: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.url().refine((value) => {
      try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol)
          && !url.username && !url.password && !url.search && !url.hash;
      } catch {
        return false;
      }
    }, 'Must be an HTTP(S) endpoint without credentials, query or fragment').optional(),
  ),
});

export type Environment = z.infer<typeof environmentSchema>;

export function loadEnvironment(source: NodeJS.ProcessEnv = process.env): Environment {
  const result = environmentSchema.safeParse(source);
  if (!result.success) {
    // Never include raw values: environment variables may contain secrets.
    const fields = [...new Set(result.error.issues.map((issue) => issue.path[0]))];
    throw new Error(`Invalid environment configuration: ${fields.join(', ')}`);
  }
  return result.data;
}
