import { GetCommand, TransactWriteCommand, type DynamoDBDocumentClient, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import type { AuthContext } from '../auth/types';
import type { Allocation, AuditLog, CollectionCentre, Delivery, EntityType, Inventory, Shelter } from '../models/entities';
import { inventoryMovementSchema, type InventoryMovement } from '../models/inventory-movement';
import { DonationRepository, type IdempotencyRecord } from './donation-repository';
import type { ReadRepository } from './management-repository';
import { entityKey, toItem } from './keys';
import { workFenceKey, workFenceOperations } from './work-fences';
import { randomUUID } from 'node:crypto';
import { deliveryHistorySchema } from '../models/delivery-history';

export interface AllocationWork { revision: number; allocations: Allocation[]; deliveries: Delivery[] }
export interface AllocationChange {
  actor: AuthContext; allocation: Allocation; before?: Allocation;
  shelter: Shelter; centre: CollectionCentre; activeParents: boolean; workRevision: number;
  inventory?: Inventory; inventoryVersion?: number;
  inventoryCheck?: Inventory;
  delivery?: Delivery; deliveryBefore?: Delivery;
  movement?: InventoryMovement; audits: AuditLog[]; idempotency?: IdempotencyRecord;
}
export interface AllocationStore {
  repo<K extends EntityType>(type: K): ReadRepository<K>;
  work(shelterId: string): Promise<AllocationWork>;
  replay(id: string): Promise<IdempotencyRecord | undefined>;
  commit(change: AllocationChange): Promise<void>;
}
export class AllocationTransactionConflict extends Error {}
export class AllocationRepository implements AllocationStore {
  private readonly shared: DonationRepository;
  constructor(private readonly client: DynamoDBDocumentClient, private readonly table: string, private readonly org: string) {
    this.shared = new DonationRepository(client, table, org);
  }
  repo<K extends EntityType>(type: K): ReadRepository<K> { return this.shared.repo(type); }
  replay(id: string) { return this.shared.replay(id); }
  async work(shelterId: string): Promise<AllocationWork> {
    // Read guard BEFORE strong partition queries. Every existing work writer
    // advances it; commit compares and advances it in one Update, not two actions.
    const { Item } = await this.client.send(new GetCommand({ TableName: this.table, Key: workFenceKey(this.org, 'Shelter', shelterId), ConsistentRead: true }));
    const [allocations, deliveries] = await Promise.all([this.repo('Allocation').all(), this.repo('Delivery').all()]);
    return { revision: Item?.revision as number | undefined ?? 0, allocations, deliveries };
  }
  async commit(c: AllocationChange) {
    if ([c.actor.organizationId, c.allocation.organizationId, c.shelter.organizationId, c.centre.organizationId,
      c.inventory?.organizationId ?? this.org, c.inventoryCheck?.organizationId ?? this.org, c.delivery?.organizationId ?? this.org].some((org) => org !== this.org)) throw new Error('Organization mismatch');
    const actions: NonNullable<TransactWriteCommandInput['TransactItems']> = [{ Put: {
      TableName: this.table, Item: toItem('Allocation', c.allocation),
      ConditionExpression: c.before ? '#v = :v AND #s = :s AND attribute_not_exists(deletedAt)' : 'attribute_not_exists(PK)',
      ...(c.before ? { ExpressionAttributeNames: { '#v': 'version', '#s': 'status' }, ExpressionAttributeValues: { ':v': c.before.version, ':s': c.before.status } } : {}),
    } },
    ...workFenceOperations(this.table, this.org, c.allocation, c.before, ['Shelter', 'CollectionCentre'], c.workRevision),
    ];
    for (const [type, parent] of [['Shelter', c.shelter], ['CollectionCentre', c.centre]] as const) actions.push({ ConditionCheck: {
      TableName: this.table, Key: entityKey(this.org, type, parent.id),
      ConditionExpression: '#v = :v AND organizationId = :org AND attribute_not_exists(deletedAt)' + (c.activeParents ? ' AND #s = :active' : ''),
      ExpressionAttributeNames: { '#v': 'version', ...(c.activeParents ? { '#s': 'status' } : {}) },
      ExpressionAttributeValues: { ':v': parent.version, ':org': this.org, ...(c.activeParents ? { ':active': 'ACTIVE' } : {}) },
    } });
    actions.push({ ConditionCheck: {
      TableName: this.table, Key: entityKey(this.org, 'Organization', this.org),
      ConditionExpression: '#s = :active AND attribute_not_exists(deletedAt)', ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':active': 'ACTIVE' },
    } }, { ConditionCheck: {
      TableName: this.table, Key: entityKey(this.org, 'User', c.actor.userId),
      ConditionExpression: '#s = :active AND #r IN (:role, :legacy) AND organizationId = :org AND attribute_not_exists(deletedAt)',
      ExpressionAttributeNames: { '#s': 'status', '#r': 'role' },
      ExpressionAttributeValues: { ':active': 'ACTIVE', ':role': 'NGO_ADMIN', ':legacy': 'NGO Admin', ':org': this.org },
    } });
    if (c.inventory) {
      const reserving = c.allocation.status === 'APPROVED';
      actions.push({ Put: { TableName: this.table, Item: toItem('Inventory', c.inventory),
        ConditionExpression: '#v = :v AND #s = :active AND attribute_not_exists(deletedAt) AND #q >= :quantity',
        ExpressionAttributeNames: { '#v': 'version', '#s': 'status', '#q': reserving ? 'availableQuantity' : 'reservedQuantity' },
        ExpressionAttributeValues: { ':v': c.inventoryVersion, ':active': 'ACTIVE', ':quantity': c.allocation.quantity },
      } });
    }
    if (c.inventoryCheck && !c.inventory) actions.push({ ConditionCheck: {
      TableName: this.table, Key: entityKey(this.org, 'Inventory', c.inventoryCheck.id),
      ConditionExpression: '#v = :v AND #s = :active AND availableQuantity >= :q AND attribute_not_exists(deletedAt)',
      ExpressionAttributeNames: { '#v': 'version', '#s': 'status' },
      ExpressionAttributeValues: { ':v': c.inventoryCheck.version, ':active': 'ACTIVE', ':q': c.allocation.quantity },
    } });
    if (c.delivery) actions.push({ Put: { TableName: this.table, Item: toItem('Delivery', c.delivery),
      ConditionExpression: c.deliveryBefore ? '#v = :v AND #s IN (:pending, :legacy) AND attribute_not_exists(volunteerId) AND attribute_not_exists(deletedAt)' : 'attribute_not_exists(PK)',
      ...(c.deliveryBefore ? { ExpressionAttributeNames: { '#v': 'version', '#s': 'status' },
        ExpressionAttributeValues: { ':v': c.deliveryBefore.version, ':pending': 'PENDING', ':legacy': 'Pending' } } : {}),
    } });
    if (c.delivery) {
      const eventId = randomUUID(), timestamp = c.delivery.updatedAt;
      const history = deliveryHistorySchema.parse({ eventId, deliveryId: c.delivery.id, allocationId: c.allocation.id,
        organizationId: this.org, event: c.deliveryBefore ? 'DELIVERY_CANCELLED' : 'DELIVERY_CREATED', actorId: c.actor.userId,
        fromStatus: c.deliveryBefore ? 'PENDING' : 'NONE', toStatus: c.delivery.status, shelterId: c.delivery.shelterId,
        destinationRevision: c.delivery.destinationRevision ?? 1, timestamp, correlationId: c.audits[0]?.correlationId ?? randomUUID() });
      actions.push({ Put: { TableName: this.table, Item: { ...history, PK: `ORG#${this.org}#TYPE#DeliveryHistory`, SK: `${timestamp}#${eventId}` }, ConditionExpression: 'attribute_not_exists(PK)' } });
    }
    if (c.movement) actions.push({ Put: { TableName: this.table,
      Item: { ...inventoryMovementSchema.parse(c.movement), PK: `ORG#${this.org}#TYPE#InventoryMovement`, SK: `${c.movement.timestamp}#${c.movement.movementId}` },
      ConditionExpression: 'attribute_not_exists(PK)',
    } });
    for (const audit of c.audits) actions.push({ Put: { TableName: this.table, Item: toItem('AuditLog', audit), ConditionExpression: 'attribute_not_exists(PK)' } });
    if (c.idempotency) actions.push({ Put: { TableName: this.table,
      Item: { ...c.idempotency, PK: `ORG#${this.org}#TYPE#Idempotency`, SK: c.idempotency.id }, ConditionExpression: 'attribute_not_exists(PK)',
    } });
    try { await this.client.send(new TransactWriteCommand({ TransactItems: actions })); }
    catch (error) {
      if (error instanceof Error && ['TransactionCanceledException', 'TransactionConflictException', 'ConditionalCheckFailedException'].includes(error.name)) throw new AllocationTransactionConflict();
      throw error;
    }
  }
}
