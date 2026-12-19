import { GetCommand, QueryCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import type { EntityType } from '../models/entities';
import { deliveryHistorySchema, type DeliveryHistory } from '../models/delivery-history';
import { inventoryMovementSchema, type InventoryMovement } from '../models/inventory-movement';
import { EntityRepository } from './entity-repository';
import type { ReadRepository } from './management-repository';
import { AppError } from '../utils/app-error';

export interface DashboardStore {
  repo<K extends EntityType>(type: K): ReadRepository<K>;
  history(limit: number, cursor?: string): Promise<{ items: DeliveryHistory[]; cursor?: string }>;
  movements(limit: number, cursor?: string): Promise<{ items: InventoryMovement[]; cursor?: string }>;
  assignment(userId: string): Promise<string | undefined>;
}
export class DashboardRepository implements DashboardStore {
  constructor(private readonly client: DynamoDBDocumentClient, private readonly table: string, private readonly org: string, private readonly signal?: AbortSignal) {}
  repo<K extends EntityType>(type: K): ReadRepository<K> { return new EntityRepository(this.client, this.table, this.org, type, this.signal); }
  async assignment(userId: string) {
    const result = await this.client.send(new GetCommand({ TableName: this.table, Key: { PK: `ORG#${this.org}#TYPE#VolunteerAssignment`, SK: userId }, ConsistentRead: true }), { ...(this.signal ? { abortSignal: this.signal } : {}) });
    return z.string().optional().parse(result.Item?.activeDeliveryId);
  }
  private async events<T>(type: string, schema: z.ZodType<T>, limit: number, cursor?: string) {
    const PK = `ORG#${this.org}#TYPE#${type}`;
    const key = cursor ? z.object({ PK: z.literal(PK), SK: z.string().min(1).max(256) }).strict().parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))) : undefined;
    const result = await this.client.send(new QueryCommand({ TableName: this.table, ConsistentRead: true, KeyConditionExpression: 'PK = :pk', ExpressionAttributeValues: { ':pk': PK }, Limit: limit, ...(key ? { ExclusiveStartKey: key } : {}) }), { ...(this.signal ? { abortSignal: this.signal } : {}) });
    const items = (result.Items ?? []).map(({ PK: _pk, SK: _sk, ...r }) => schema.parse(r));
    if (items.some(r => (r as { organizationId: string }).organizationId !== this.org)) throw new AppError(404, 'RESOURCE_UNAVAILABLE', 'Resource unavailable');
    return { items, ...(result.LastEvaluatedKey ? { cursor: Buffer.from(JSON.stringify(result.LastEvaluatedKey)).toString('base64url') } : {}) };
  }
  history(limit: number, cursor?: string) { return this.events('DeliveryHistory', deliveryHistorySchema, limit, cursor); }
  movements(limit: number, cursor?: string) { return this.events('InventoryMovement', inventoryMovementSchema, limit, cursor); }
}
