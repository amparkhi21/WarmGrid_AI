import { CognitoJwtVerifier } from 'aws-jwt-verify';
import type { Jwks } from 'aws-jwt-verify/jwk';
import { SimpleJwksCache } from 'aws-jwt-verify/jwk';
import { z } from 'zod';
import type { Environment } from '../config/env';
import type { TokenVerifier } from './types';

export function cognitoIssuer(userPoolId: string) {
  const region = userPoolId.split('_')[0]!;
  const suffix = region.startsWith('cn-') ? 'amazonaws.com.cn' : 'amazonaws.com';
  return `https://cognito-idp.${region}.${suffix}/${userPoolId}`;
}

// Optional JWKS is a trusted construction-time test fixture, never request input.
export function createCognitoTokenVerifier(config: Environment, jwks?: Jwks): TokenVerifier {
  if (!config.COGNITO_USER_POOL_ID || !config.COGNITO_CLIENT_ID) throw new Error('Cognito configuration is required');
  const issuer = cognitoIssuer(config.COGNITO_USER_POOL_ID);
  const claimsSchema = z.object({
    iss: z.literal(issuer), sub: z.string().min(1).max(128),
    token_use: z.literal('access'), client_id: z.literal(config.COGNITO_CLIENT_ID),
    exp: z.number().int().positive(), iat: z.number().int().nonnegative(), scope: z.string().default(''),
  });
  const verifier = CognitoJwtVerifier.create({
    userPoolId: config.COGNITO_USER_POOL_ID, clientId: config.COGNITO_CLIENT_ID,
    tokenUse: 'access', graceSeconds: 0, includeRawJwtInErrors: false,
    customJwtCheck: ({ header }) => { if (header.alg !== 'RS256') throw new Error('Unsupported token algorithm'); },
  }, jwks ? { jwksCache: new SimpleJwksCache({ fetcher: { fetch: async () => { throw new Error('Offline JWKS fixture has no matching key'); } } }) } : undefined);
  if (jwks) verifier.cacheJwks(jwks);
  return {
    async verify(token) {
      const claims = claimsSchema.parse(await verifier.verify(token));
      const now = Math.floor(Date.now() / 1000);
      if (claims.exp <= now || claims.iat > now || claims.exp <= claims.iat) throw new Error('Invalid token timestamps');
      return { provider: 'cognito', issuer, subject: claims.sub, scopes: claims.scope.split(' ').filter(Boolean) };
    },
  };
}
