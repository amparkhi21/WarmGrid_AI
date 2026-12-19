import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Environment } from '../../config/env';
import type { AuthContext } from '../../auth/types';
import { idSchema, resourceTypeSchema } from '../../models/entities';
import { AppError } from '../../utils/app-error';
import type { AIProposalGuard } from '../../services/allocation-service';

const localKey = randomBytes(32);
const referenceSchema = z.object({
  id: z.uuid(), organizationId: idSchema, userId: idSchema, expiresAt: z.number().int(),
  shelterId: idSchema, collectionCentreId: idSchema, resourceType: resourceTypeSchema,
  quantity: z.number().int().min(1).max(1000000), priorityScore: z.number().min(0).max(100),
  explanation: z.string().max(2000), shelterVersion: z.number().int().positive(), centreVersion: z.number().int().positive(),
  requirementVersion: z.number().int().positive(), inventoryVersion: z.number().int().positive(), workFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type RecommendationReference = z.infer<typeof referenceSchema>;
export class RecommendationSigner {
  private readonly key: Buffer;
  constructor(config: Environment) { this.key = config.AI_RECOMMENDATION_SIGNING_KEY ? Buffer.from(config.AI_RECOMMENDATION_SIGNING_KEY, 'base64') : localKey; }
  issue(actor: AuthContext, input: Omit<RecommendationReference, 'id' | 'organizationId' | 'userId' | 'expiresAt'>) {
    const payload = referenceSchema.parse({ ...input, id: randomUUID(), organizationId: actor.organizationId, userId: actor.userId, expiresAt: Date.now() + 120000 });
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return { recommendationRef: `${encoded}.${createHmac('sha256', this.key).update(encoded).digest('base64url')}`,
      proposalKey: `ai-${payload.id}`, recommendationExpiresAt: new Date(payload.expiresAt).toISOString() };
  }
  verify(actor: AuthContext, token: string, key: string): RecommendationReference & AIProposalGuard {
    try {
      const [encoded, signature, extra] = token.split('.');
      if (!encoded || !signature || extra) throw new Error();
      const supplied = Buffer.from(signature, 'base64url'), expected = createHmac('sha256', this.key).update(encoded).digest();
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error();
      const payload = referenceSchema.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')));
      if (payload.organizationId !== actor.organizationId || payload.userId !== actor.userId || key !== `ai-${payload.id}`) throw new Error();
      // Expiry is checked after durable replay lookup by AllocationService.
      return payload;
    } catch { throw new AppError(400, 'AI_INVALID_RECOMMENDATION', 'Recommendation reference or idempotency key is invalid'); }
  }
}
