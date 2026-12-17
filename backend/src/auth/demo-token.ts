import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { TokenVerifier } from './types';

export const DEMO_ISSUER = 'urn:warmgrid:local-demo';
export const DEMO_AUDIENCE = 'warmgrid-local-demo';
const headerSchema = z.object({ alg: z.literal('HS256'), typ: z.literal('JWT') }).strict();
const claimsSchema = z.object({
  iss: z.literal(DEMO_ISSUER), aud: z.literal(DEMO_AUDIENCE),
  sub: z.string().min(1).max(128), token_use: z.literal('access'),
  iat: z.number().int().nonnegative(), exp: z.number().int().positive(), jti: z.uuid(),
}).strict();
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const signature = (input: string, key: string) => createHmac('sha256', Buffer.from(key, 'base64')).update(input).digest();

export function createDemoToken(identityId: string, key: string, ttlSeconds: number, now = Math.floor(Date.now() / 1000)) {
  const claims = claimsSchema.parse({ iss: DEMO_ISSUER, aud: DEMO_AUDIENCE, sub: identityId,
    token_use: 'access', iat: now, exp: now + ttlSeconds, jti: randomUUID() });
  const content = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`;
  return `${content}.${signature(content, key).toString('base64url')}`;
}

export function createDemoTokenVerifier(key: string): TokenVerifier {
  return {
    async verify(token) {
      if (token.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new Error('Invalid token');
      const [header, body, provided] = token.split('.') as [string, string, string];
      headerSchema.parse(JSON.parse(Buffer.from(header, 'base64url').toString('utf8')));
      const expected = signature(`${header}.${body}`, key);
      const actual = Buffer.from(provided, 'base64url');
      if (provided !== actual.toString('base64url') || actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error('Invalid signature');
      const claims = claimsSchema.parse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
      const now = Math.floor(Date.now() / 1000);
      if (claims.exp <= now || claims.iat > now || claims.exp <= claims.iat || claims.exp - claims.iat > 900) throw new Error('Invalid token lifetime');
      return { provider: 'demo', issuer: DEMO_ISSUER, subject: claims.sub, scopes: [] };
    },
  };
}
