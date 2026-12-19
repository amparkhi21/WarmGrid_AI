import { GetCommand, QueryCommand, TransactWriteCommand, type DynamoDBDocumentClient, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import type { AuthContext } from '../auth/types';
import { type AuditLog, type Donation, type EntityType, type Inventory, type User } from '../models/entities';
import { inventoryMovementSchema, type InventoryMovement } from '../models/inventory-movement';
import { EntityRepository } from './entity-repository';
import type { ReadRepository } from './management-repository';
import { entityKey, toItem } from './keys';
import { AppError } from '../utils/app-error';
import { z } from 'zod';

export interface DonationResult { record: Record<string, unknown>; status: number }
export interface IdempotencyRecord { id: string; fingerprint: string; result: DonationResult; createdAt: string }
export interface DonationChange {
  actor: AuthContext; donation: Donation; expectedVersion?: number; centreRequired: boolean;
  donor?: User; inventory?: Inventory; inventoryVersion?: number; movement?: InventoryMovement;
  audits: AuditLog[]; idempotency?: IdempotencyRecord;
}
export interface DonationStore {
  repo<K extends EntityType>(type: K): ReadRepository<K>;
  replay(id: string): Promise<IdempotencyRecord | undefined>;
  movements(limit: number, cursor?: string): Promise<{ items: InventoryMovement[]; cursor?: string }>;
  commit(change: DonationChange): Promise<void>;
}
export class DonationTransactionConflict extends Error {}
const movementCursor = z.object({ PK: z.string(), SK: z.string().min(1).max(256) }).strict();

export class DonationRepository implements DonationStore {
  constructor(private readonly client: DynamoDBDocumentClient, private readonly table: string, private readonly org: string) {}
  repo<K extends EntityType>(type: K): ReadRepository<K> { return new EntityRepository(this.client, this.table, this.org, type); }
  private idempotencyKey(id: string) { return { PK: `ORG#${this.org}#TYPE#Idempotency`, SK: id }; }
  async replay(id: string) {
    const { Item } = await this.client.send(new GetCommand({ TableName: this.table, Key: this.idempotencyKey(id), ConsistentRead: true }));
    if (!Item) return undefined;
    return { id: Item.id, fingerprint: Item.fingerprint, result: Item.result, createdAt: Item.createdAt } as IdempotencyRecord;
  }
  async movements(limit: number, cursor?: string) {
    const PK = `ORG#${this.org}#TYPE#InventoryMovement`;
    let key: z.infer<typeof movementCursor> | undefined;
    if (cursor) {
      try { key = movementCursor.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))); if (key.PK !== PK) throw new Error(); }
      catch { throw new AppError(400, 'INVALID_CURSOR', 'Invalid pagination cursor'); }
    }
    const result = await this.client.send(new QueryCommand({ TableName: this.table, ConsistentRead: true,
      KeyConditionExpression: 'PK = :pk', ExpressionAttributeValues: { ':pk': PK }, Limit: limit,
      ...(key ? { ExclusiveStartKey: key } : {}),
    }));
    const items = (result.Items ?? []).map(({ PK: _pk, SK: _sk, ...item }) => inventoryMovementSchema.parse(item));
    return { items, ...(result.LastEvaluatedKey ? { cursor: Buffer.from(JSON.stringify(result.LastEvaluatedKey)).toString('base64url') } : {}) };
  }
  operations(change: DonationChange): NonNullable<TransactWriteCommandInput['TransactItems']> {
    const { actor, donation: donation, inventory, movement } = change;
    if (actor.organizationId !== this.org || donation.organizationId !== this.org
      || (inventory && inventory.organizationId !== this.org) || (movement && movement.organizationId !== this.org)) throw new Error('Organization mismatch');
    const creating = change.expectedVersion === undefined;
    const actions: NonNullable<TransactWriteCommandInput['TransactItems']> = [{ Put: {
      TableName: this.table, Item: toItem('Donation', donation),
      ConditionExpression: creating ? 'attribute_not_exists(PK)' : '#v = :v AND #s IN (:pending, :pledged) AND attribute_not_exists(deletedAt)' + (actor.role === 'DONOR' ? ' AND donorId = :owner' : ''),
      ...(creating ? {} : { ExpressionAttributeNames: { '#v': 'version', '#s': 'status' }, ExpressionAttributeValues: {
        ':v': change.expectedVersion, ':pending': 'PENDING', ':pledged': 'PLEDGED', ...(actor.role === 'DONOR' ? { ':owner': actor.userId } : {}),
      } }),
    } }];
    const activeCheck = (type: 'Organization' | 'CollectionCentre', id: string) => ({ ConditionCheck: {
      TableName: this.table, Key: entityKey(this.org, type, id),
      ConditionExpression: '#s = :active AND organizationId = :org AND attribute_not_exists(deletedAt)',
      ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':active': 'ACTIVE', ':org': this.org },
    } });
    actions.push(activeCheck('Organization', this.org));
    if (change.centreRequired) actions.push(activeCheck('CollectionCentre', donation.collectionCentreId));
    const legacy = actor.role === 'NGO_ADMIN' ? 'NGO Admin' : 'Donor';
    actions.push({ ConditionCheck: {
      TableName: this.table, Key: entityKey(this.org, 'User', actor.userId),
      ConditionExpression: '#s = :active AND #r IN (:role, :legacy) AND organizationId = :org AND attribute_not_exists(deletedAt)',
      ExpressionAttributeNames: { '#s': 'status', '#r': 'role' },
      ExpressionAttributeValues: { ':active': 'ACTIVE', ':role': actor.role, ':legacy': legacy, ':org': this.org },
    } });
    if (change.donor && change.donor.id !== actor.userId) actions.push({ ConditionCheck: {
      TableName: this.table, Key: entityKey(this.org, 'User', change.donor.id),
      ConditionExpression: '#s = :active AND #r IN (:role, :legacy) AND #v = :v AND organizationId = :org AND attribute_not_exists(deletedAt)',
      ExpressionAttributeNames: { '#s': 'status', '#r': 'role', '#v': 'version' },
      ExpressionAttributeValues: { ':active': 'ACTIVE', ':role': 'DONOR', ':legacy': 'Donor', ':v': change.donor.version, ':org': this.org },
    } });
    if (inventory) actions.push({ Put: {
      TableName: this.table, Item: toItem('Inventory', inventory),
      ConditionExpression: change.inventoryVersion === undefined ? 'attribute_not_exists(PK)' : '#v = :v AND #s = :active AND attribute_not_exists(deletedAt)',
      ...(change.inventoryVersion === undefined ? {} : { ExpressionAttributeNames: { '#v': 'version', '#s': 'status' },
        ExpressionAttributeValues: { ':v': change.inventoryVersion, ':active': 'ACTIVE' } }),
    } });
    if (movement) actions.push({ Put: { TableName: this.table,
      Item: { ...inventoryMovementSchema.parse(movement), PK: `ORG#${this.org}#TYPE#InventoryMovement`, SK: `${movement.timestamp}#${movement.movementId}` },
      ConditionExpression: 'attribute_not_exists(PK)',
    } });
    for (const audit of change.audits) actions.push({ Put: { TableName: this.table, Item: toItem('AuditLog', audit), ConditionExpression: 'attribute_not_exists(PK)' } });
    if (change.idempotency) actions.push({ Put: { TableName: this.table,
      Item: { ...change.idempotency, ...this.idempotencyKey(change.idempotency.id) }, ConditionExpression: 'attribute_not_exists(PK)',
    } });
    return actions;
  }
  async commit(change: DonationChange) {
    const actions = this.operations(change);
    try { await this.client.send(new TransactWriteCommand({ TransactItems: actions })); }
    catch (error) {
      if (error instanceof Error && ['TransactionCanceledException', 'TransactionConflictException', 'ConditionalCheckFailedException'].includes(error.name)) throw new DonationTransactionConflict();
      throw error;
    }
  }
}
