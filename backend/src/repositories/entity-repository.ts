import { randomUUID } from 'node:crypto';
import { GetCommand, PutCommand, QueryCommand, TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import { type Entities, type EntityType, idSchema, parseEntity } from '../models/entities';
import { entityKey, fromItem, partition, toItem } from './keys';
import { workFenceOperations, type WorkRecord } from './work-fences';

export class RecordConflictError extends Error {}
export class OrganizationIsolationError extends Error {}
const cursorSchema = z.object({
  scope: z.string(), key: z.object({ PK: z.string(), SK: idSchema,
    GSI1PK: z.string().optional(), GSI1SK: z.string().optional(),
    GSI2PK: z.string().optional(), GSI2SK: z.string().optional(),
  }).strict(),
}).strict();
export interface ListOptions { limit?: number; cursor?: string; status?: string; relatedId?: string }

export class EntityRepository<K extends EntityType> {
  constructor(
    protected readonly client: DynamoDBDocumentClient,
    protected readonly tableName: string,
    public readonly organizationId: string,
    public readonly type: K,
    private readonly readSignal?: AbortSignal,
  ) { idSchema.parse(organizationId); }

  protected validate(value: unknown): Entities[K] {
    const entity = parseEntity(this.type, value);
    if (entity.organizationId !== this.organizationId) throw new OrganizationIsolationError('Organization mismatch');
    return entity;
  }

  async get(id: string): Promise<Entities[K] | undefined> {
    const command = new GetCommand({
      TableName: this.tableName, Key: entityKey(this.organizationId, this.type, id), ConsistentRead: true,
    });
    const result = this.readSignal ? await this.client.send(command, { abortSignal: this.readSignal }) : await this.client.send(command);
    if (!result.Item) return undefined;
    const item = this.validate(fromItem(result.Item));
    return item.deletedAt ? undefined : item;
  }

  async create(value: Entities[K]): Promise<Entities[K]> {
    const item = this.validate(value);
    if (item.version !== 1 || item.deletedAt || item.createdAt !== item.updatedAt) throw new Error('New records require version 1 and matching timestamps');
    await this.conditionalPut(item, 'attribute_not_exists(PK)');
    return item;
  }

  // Full replacement uses a caller-supplied version; IDs/tenant/creation time cannot change.
  async replace(value: Entities[K], expectedVersion: number): Promise<Entities[K]> {
    z.number().int().positive().parse(expectedVersion);
    const input = this.validate(value);
    const current = await this.get(input.id);
    if (!current || current.version !== expectedVersion || input.version !== expectedVersion
      || input.createdAt !== current.createdAt || input.deletedAt) throw new RecordConflictError('Record missing, archived or stale');
    const item = this.validate({ ...input, version: expectedVersion + 1, updatedAt: new Date().toISOString() });
    await this.conditionalPut(item, '#version = :expected AND attribute_not_exists(deletedAt)', expectedVersion, current);
    return item;
  }

  // Delete is intentionally archival: no physical records are removed in Phase 02.
  async archive(id: string, expectedVersion: number): Promise<void> {
    z.number().int().positive().parse(expectedVersion);
    const current = await this.get(id);
    if (!current || current.version !== expectedVersion) throw new RecordConflictError('Record missing, archived or stale');
    const now = new Date().toISOString();
    const item = this.validate({ ...current, updatedAt: now, deletedAt: now, version: expectedVersion + 1 });
    await this.conditionalPut(item, '#version = :expected AND attribute_not_exists(deletedAt)', expectedVersion, current);
  }

  private async conditionalPut(item: Entities[K], condition: string, expectedVersion?: number, before?: Entities[K]) {
    try {
      const put = {
        TableName: this.tableName, Item: toItem(this.type, item), ConditionExpression: condition,
        ...(expectedVersion === undefined ? {} : {
          ExpressionAttributeNames: { '#version': 'version' }, ExpressionAttributeValues: { ':expected': expectedVersion },
        }),
      };
      if (this.type === 'Allocation' || this.type === 'Delivery') {
        await this.client.send(new TransactWriteCommand({ TransactItems: [
          { Put: put }, ...workFenceOperations(this.tableName, this.organizationId, item as WorkRecord, before as WorkRecord | undefined),
        ] }));
      } else await this.client.send(new PutCommand(put));
    } catch (error) {
      if (error instanceof Error && error.name === 'ConditionalCheckFailedException') throw new RecordConflictError('Record exists or version changed');
      if (error instanceof Error && ['TransactionCanceledException', 'TransactionConflictException'].includes(error.name)) throw new RecordConflictError('Record or related work changed');
      throw error;
    }
  }

  async list(options: ListOptions = {}): Promise<{ items: Entities[K][]; cursor?: string }> {
    const limit = z.number().int().min(1).max(100).parse(options.limit ?? 25);
    if (options.status !== undefined && options.relatedId !== undefined) throw new Error('Choose status or relationship index');
    const pk = partition(this.organizationId, this.type);
    const index = options.status !== undefined ? 'GSI1' : options.relatedId !== undefined ? 'GSI2' : undefined;
    const value = index === 'GSI1' ? `${pk}#STATUS#${options.status}` : index === 'GSI2' ? `${pk}#REL#${options.relatedId}` : pk;
    const scope = JSON.stringify([this.tableName, pk, index, value]);
    let key: z.infer<typeof cursorSchema>['key'] | undefined;
    if (options.cursor) {
      if (options.cursor.length > 4096) throw new Error('Invalid pagination cursor');
      const cursor = cursorSchema.parse(JSON.parse(Buffer.from(options.cursor, 'base64url').toString('utf8')));
      if (cursor.scope !== scope || cursor.key.PK !== pk
        || (index && cursor.key[`${index}PK`] !== value)) throw new OrganizationIsolationError('Pagination scope mismatch');
      key = cursor.key;
    }
    const command = new QueryCommand({
      TableName: this.tableName, ...(index ? { IndexName: index } : { ConsistentRead: true }),
      KeyConditionExpression: '#pk = :pk', ExpressionAttributeNames: { '#pk': index ? `${index}PK` : 'PK' },
      ExpressionAttributeValues: { ':pk': value }, FilterExpression: 'attribute_not_exists(deletedAt)',
      Limit: limit, ...(key ? { ExclusiveStartKey: key } : {}),
    });
    const result = this.readSignal ? await this.client.send(command, { abortSignal: this.readSignal }) : await this.client.send(command);
    const items = (result.Items ?? []).map((item) => this.validate(fromItem(item)));
    return { items, ...(result.LastEvaluatedKey ? {
      cursor: Buffer.from(JSON.stringify({ scope, key: result.LastEvaluatedKey })).toString('base64url'),
    } : {}) };
  }

  async all(): Promise<Entities[K][]> {
    const items: Entities[K][] = [];
    let cursor: string | undefined;
    do {
      const page = await this.list({ limit: 100, ...(cursor ? { cursor } : {}) });
      items.push(...page.items); cursor = page.cursor;
    } while (cursor);
    return items;
  }
}

// Convenient IDs for callers; seeds deliberately use deterministic IDs instead.
export const newEntityId = () => randomUUID();
