import { createHash } from 'node:crypto';
import { GetCommand, TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import { idSchema } from '../models/entities';
import { EntityRepository, RecordConflictError } from './entity-repository';
import { entityKey } from './keys';
import type { AuthStore, IdentityBinding } from '../auth/types';

const bindingSchema = z.object({
  issuer: z.url().refine((value) => value.startsWith('https://')),
  subject: z.string().min(1).max(128), organizationId: idSchema, userId: idSchema,
});
export function identityKey(issuer: string, subject: string) {
  return { PK: `AUTH#${createHash('sha256').update(JSON.stringify([issuer, subject])).digest('hex')}`, SK: 'BINDING' };
}

export class IdentityRepository implements AuthStore {
  constructor(private readonly client: DynamoDBDocumentClient, private readonly table: string) {}
  async getBinding(issuer: string, subject: string): Promise<IdentityBinding | undefined> {
    const { Item } = await this.client.send(new GetCommand({ TableName: this.table, Key: identityKey(issuer, subject), ConsistentRead: true }));
    if (!Item || Item.status !== 'ACTIVE' || Item.deletedAt) return undefined;
    const binding = bindingSchema.parse(Item);
    if (binding.issuer !== issuer || binding.subject !== subject) return undefined;
    return binding;
  }
  getUser(organizationId: string, userId: string) {
    return new EntityRepository(this.client, this.table, organizationId, 'User').get(userId);
  }
  getOrganization(organizationId: string) {
    return new EntityRepository(this.client, this.table, organizationId, 'Organization').get(organizationId);
  }

  // Trusted provisioning API only. No HTTP handler calls this method, and JWT
  // claims/email matches never create a binding or grant an organization/role.
  async bindProvisionedIdentity(input: IdentityBinding) {
    const binding = bindingSchema.parse(input);
    const existing = await this.getBinding(binding.issuer, binding.subject);
    if (existing) {
      if (existing.organizationId === binding.organizationId && existing.userId === binding.userId) return false;
      throw new RecordConflictError('Identity is already bound');
    }
    await this.client.send(new TransactWriteCommand({ TransactItems: [
      { Put: { TableName: this.table, Item: { ...binding, ...identityKey(binding.issuer, binding.subject),
        entityType: 'IdentityBinding', status: 'ACTIVE', version: 1, createdAt: new Date().toISOString() },
        ConditionExpression: 'attribute_not_exists(PK)' } },
      ...(['User', 'Organization'] as const).map((type) => ({ ConditionCheck: {
        TableName: this.table, Key: entityKey(binding.organizationId, type, type === 'User' ? binding.userId : binding.organizationId),
        ConditionExpression: 'attribute_exists(PK) AND #s = :active AND organizationId = :org AND attribute_not_exists(deletedAt)',
        ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':active': 'ACTIVE', ':org': binding.organizationId },
      } })),
    ] }));
    return true;
  }
}
