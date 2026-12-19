import { z } from 'zod';

export const aiConfigurationSchema = z.object({
  AI_ENGINE_ENABLED: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  AI_ENGINE_URL: z.string().default('http://127.0.0.1:8002'),
  AI_ENGINE_TIMEOUT_MS: z.coerce.number().int().min(100).max(60000).default(15000),
  AI_ENGINE_MAX_RETRIES: z.coerce.number().int().min(0).max(3).default(1),
  AI_ENGINE_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(25).default(4),
  AI_ENGINE_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).max(300).default(30),
  AI_ENGINE_MAX_RESPONSE_BYTES: z.coerce.number().int().min(1024).max(8388608).default(4194304),
  AI_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(300).default(30),
  AI_ENGINE_APPROVED_ORIGIN: z.string().optional(),
  AI_ENGINE_SERVICE_TOKEN: z.string().regex(/^[A-Za-z0-9._~-]{32,2048}$/).optional(),
  AI_RECOMMENDATION_SIGNING_KEY: z.string().refine(v => { const b = Buffer.from(v, 'base64'); return b.length >= 32 && b.length <= 64 && b.toString('base64') === v; }).optional(),
});

export function validateAIConfiguration(config: z.infer<typeof aiConfigurationSchema> & { NODE_ENV: string }, source: NodeJS.ProcessEnv, issue: (name: string) => void) {
  try {
    const url = new URL(config.AI_ENGINE_URL);
    if (url.origin !== config.AI_ENGINE_URL || url.username || url.password || !['http:', 'https:'].includes(url.protocol)) throw new Error();
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    const deployed = config.NODE_ENV === 'production' || Boolean(source.AWS_LAMBDA_FUNCTION_NAME || source.AWS_EXECUTION_ENV?.startsWith('AWS_Lambda'));
    if (config.AI_ENGINE_ENABLED && (deployed || !local)) {
      // An explicit deployment allowlist and gateway-managed service credential.
      // The current Python process is loopback-only and does not validate tokens.
      if (local || url.protocol !== 'https:' || config.AI_ENGINE_APPROVED_ORIGIN !== url.origin) throw new Error();
      if (!config.AI_ENGINE_SERVICE_TOKEN) issue('AI_ENGINE_SERVICE_TOKEN');
      if (config.AI_ENGINE_ENABLED && !config.AI_RECOMMENDATION_SIGNING_KEY) issue('AI_RECOMMENDATION_SIGNING_KEY');
    } else if (!local && url.protocol !== 'https:') throw new Error();
  } catch { issue('AI_ENGINE_URL'); }
}
