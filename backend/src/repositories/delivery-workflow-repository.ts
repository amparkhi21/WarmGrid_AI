import { GetCommand, QueryCommand, TransactWriteCommand, type DynamoDBDocumentClient, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import type { AuthContext } from '../auth/types';
import { normalizeRole } from '../auth/roles';
import { type Allocation, type AuditLog, type Delivery, type Entities, type EntityType, parseEntity } from '../models/entities';
import { deliveryHistorySchema, type DeliveryHistory } from '../models/delivery-history';
import { inventoryMovementSchema, type InventoryMovement } from '../models/inventory-movement';
import { DonationRepository, type IdempotencyRecord } from './donation-repository';
import type { ReadRepository } from './management-repository';
import { entityKey, toItem } from './keys';
import { workFenceKey } from './work-fences';
import { AppError } from '../utils/app-error';

export interface DeliveryWork { revisions: Record<string, number>; allocations: Allocation[]; deliveries: Delivery[] }
export interface WorkflowEntity {
  type: EntityType; before: Entities[EntityType]; after?: Entities[EntityType]; active?: boolean; managerId?: string;
  minimum?: { field: 'reservedQuantity' | 'inTransitQuantity'; quantity: number };
}
export interface AssignmentChange { userId: string; volunteerId: string; deliveryId: string; mode: 'claim' | 'hold' | 'release' | 'empty' }
export interface DeliveryChange {
  actor: AuthContext; entities: WorkflowEntity[]; shelterRevisions: Record<string, number>; centreId?: string;
  assignment?: AssignmentChange; history?: DeliveryHistory; movement?: InventoryMovement;
  audits: AuditLog[]; idempotency?: IdempotencyRecord;
}
export interface DeliveryWorkflowStore {
  repo<K extends EntityType>(type: K): ReadRepository<K>;
  work(shelterIds: string[]): Promise<DeliveryWork>;
  assignment(userId: string): Promise<string | undefined>;
  replay(id: string): Promise<IdempotencyRecord | undefined>;
  history(limit: number, cursor?: string): Promise<{ items: DeliveryHistory[]; cursor?: string }>;
  commit(change: DeliveryChange): Promise<void>;
}
export class DeliveryTransactionConflict extends Error {}
export class DeliveryWorkflowRepository implements DeliveryWorkflowStore {
  private readonly shared: DonationRepository;
  constructor(private readonly client: DynamoDBDocumentClient, private readonly table: string, private readonly org: string) {
    this.shared = new DonationRepository(client, table, org);
  }
  repo<K extends EntityType>(type: K): ReadRepository<K> { return this.shared.repo(type); }
  replay(id: string) { return this.shared.replay(id); }
  private assignmentKey(userId: string) { return { PK: `ORG#${this.org}#TYPE#VolunteerAssignment`, SK: userId }; }
  async assignment(userId: string) {
    const { Item } = await this.client.send(new GetCommand({ TableName: this.table, Key: this.assignmentKey(userId), ConsistentRead: true }));
    return (Item?.activeDeliveryId ?? Item?.activePickupId) as string | undefined;
  }
  async work(shelterIds: string[]): Promise<DeliveryWork> {
    const revisions: Record<string, number> = {};
    await Promise.all([...new Set(shelterIds)].map(async (id) => {
      const { Item } = await this.client.send(new GetCommand({ TableName: this.table, Key: workFenceKey(this.org, 'Shelter', id), ConsistentRead: true }));
      revisions[id] = Item?.revision as number | undefined ?? 0;
    }));
    const [allocations, deliveries] = await Promise.all([this.repo('Allocation').all(), this.repo('Delivery').all()]);
    return { revisions, allocations, deliveries };
  }
  async history(limit: number, cursor?: string) {
    const PK = `ORG#${this.org}#TYPE#DeliveryHistory`; let key;
    if (cursor) {
      try { key = z.object({ PK: z.literal(PK), SK: z.string().min(1).max(256) }).strict().parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))); }
      catch { throw new AppError(400, 'INVALID_CURSOR', 'Invalid pagination cursor'); }
    }
    const result = await this.client.send(new QueryCommand({ TableName: this.table, ConsistentRead: true, KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': PK }, Limit: limit, ...(key ? { ExclusiveStartKey: key } : {}) }));
    return { items: (result.Items ?? []).map(({ PK: _pk, SK: _sk, ...item }) => deliveryHistorySchema.parse(item)),
      ...(result.LastEvaluatedKey ? { cursor: Buffer.from(JSON.stringify(result.LastEvaluatedKey)).toString('base64url') } : {}) };
  }
  async commit(c: DeliveryChange) {
    if (c.actor.organizationId !== this.org || c.entities.some((e) => e.before.organizationId !== this.org || (e.after && e.after.organizationId !== this.org))) throw new Error('Organization mismatch');
    const actions: NonNullable<TransactWriteCommandInput['TransactItems']> = [];
    const seen = new Set<string>();
    for (const e of c.entities) {
      const before = parseEntity(e.type, e.before), key = entityKey(this.org, e.type, before.id), identity = `${key.PK}/${key.SK}`;
      if (seen.has(identity)) throw new Error('Duplicate transaction entity'); seen.add(identity);
      const names: Record<string, string> = { '#v': 'version', '#s': 'status' };
      const values: Record<string, unknown> = { ':v': before.version, ':s': before.status, ':org': this.org };
      let condition = '#v = :v AND #s = :s AND organizationId = :org AND attribute_not_exists(deletedAt)';
      if (e.active && before.status !== 'ACTIVE') throw new Error('Inactive transaction parent');
      if (e.managerId) { values[':manager'] = e.managerId; condition += ' AND assignedManagerId = :manager'; }
      if (e.type === 'Delivery') {
        const d = before as Delivery; names['#dest'] = 'destinationRevision';
        if (d.destinationRevision === undefined) condition += ' AND attribute_not_exists(#dest)';
        else { values[':dest'] = d.destinationRevision; condition += ' AND #dest = :dest'; }
        if (d.volunteerId) { values[':volunteer'] = d.volunteerId; condition += ' AND volunteerId = :volunteer'; }
        else condition += ' AND attribute_not_exists(volunteerId)';
      }
      if (e.minimum) { names['#quantity'] = e.minimum.field; values[':quantity'] = e.minimum.quantity; condition += ' AND #quantity >= :quantity'; }
      const common = { TableName: this.table, ConditionExpression: condition, ExpressionAttributeNames: names, ExpressionAttributeValues: values };
      if (e.after) {
        const after = parseEntity(e.type, e.after);
        if (after.id !== before.id || after.version !== before.version + 1 || after.createdAt !== before.createdAt) throw new Error('Invalid entity revision');
        actions.push({ Put: { ...common, Item: toItem(e.type, after) } });
      } else actions.push({ ConditionCheck: { ...common, Key: key } });
    }
    for (const [id, revision] of Object.entries(c.shelterRevisions)) actions.push({ Update: {
      TableName: this.table, Key: workFenceKey(this.org, 'Shelter', id), UpdateExpression: 'ADD revision :one',
      ConditionExpression: revision === 0 ? 'attribute_not_exists(PK)' : 'revision = :revision',
      ExpressionAttributeValues: { ':one': 1, ...(revision ? { ':revision': revision } : {}) },
    } });
    if (c.centreId) actions.push({ Update: { TableName: this.table, Key: workFenceKey(this.org, 'CollectionCentre', c.centreId),
      UpdateExpression: 'ADD revision :one', ExpressionAttributeValues: { ':one': 1 } } });
    const legacy = { NGO_ADMIN: 'NGO Admin', VOLUNTEER: 'Volunteer', SHELTER_MANAGER: 'Shelter Manager', DONOR: 'Donor' }[c.actor.role];
    actions.push({ ConditionCheck: { TableName: this.table, Key: entityKey(this.org, 'User', c.actor.userId),
      ConditionExpression: '#s = :active AND #r IN (:role, :legacy) AND organizationId = :org AND attribute_not_exists(deletedAt)',
      ExpressionAttributeNames: { '#s': 'status', '#r': 'role' }, ExpressionAttributeValues: { ':active': 'ACTIVE', ':role': normalizeRole(c.actor.role), ':legacy': legacy, ':org': this.org },
    } }, { ConditionCheck: { TableName: this.table, Key: entityKey(this.org, 'Organization', this.org),
      ConditionExpression: '#s = :active AND attribute_not_exists(deletedAt)', ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':active': 'ACTIVE' },
    } });
    if (c.assignment) {
      const a = c.assignment, common = { TableName: this.table, Key: this.assignmentKey(a.userId) };
      if(a.mode==='claim')actions.push({ConditionCheck:{TableName:this.table,Key:{PK:`ORG#${this.org}#TYPE#CitizenAssignment`,SK:a.userId},ConditionExpression:'attribute_not_exists(PK) OR expiresAtEpoch <= :now',ExpressionAttributeValues:{':now':Math.floor(Date.now()/1000)}}});
      if (a.mode === 'empty') actions.push({ ConditionCheck: { ...common, ConditionExpression: 'attribute_not_exists(activeDeliveryId) AND attribute_not_exists(activePickupId)' } });
      else actions.push({ Update: { ...common,
        UpdateExpression: a.mode === 'release' ? 'REMOVE activeDeliveryId, volunteerId ADD revision :one' : 'SET activeDeliveryId = :delivery, volunteerId = :volunteer ADD revision :one',
        ConditionExpression: a.mode === 'claim' ? 'attribute_not_exists(activeDeliveryId) AND attribute_not_exists(activePickupId)' : 'attribute_not_exists(activeDeliveryId) OR (activeDeliveryId = :delivery AND volunteerId = :volunteer)',
        ExpressionAttributeValues: { ':one': 1, ...(a.mode === 'claim' || a.mode === 'hold' || a.mode === 'release' ? { ':delivery': a.deliveryId, ':volunteer': a.volunteerId } : {}) },
      } });
    }
    if (c.history) actions.push({ Put: { TableName: this.table, Item: { ...deliveryHistorySchema.parse(c.history),
      PK: `ORG#${this.org}#TYPE#DeliveryHistory`, SK: `${c.history.timestamp}#${c.history.eventId}` }, ConditionExpression: 'attribute_not_exists(PK)' } });
    if (c.movement) actions.push({ Put: { TableName: this.table, Item: { ...inventoryMovementSchema.parse(c.movement),
      PK: `ORG#${this.org}#TYPE#InventoryMovement`, SK: `${c.movement.timestamp}#${c.movement.movementId}` }, ConditionExpression: 'attribute_not_exists(PK)' } });
    for (const audit of c.audits) actions.push({ Put: { TableName: this.table, Item: toItem('AuditLog', audit), ConditionExpression: 'attribute_not_exists(PK)' } });
    if (c.idempotency) actions.push({ Put: { TableName: this.table, Item: { ...c.idempotency, PK: `ORG#${this.org}#TYPE#Idempotency`, SK: c.idempotency.id }, ConditionExpression: 'attribute_not_exists(PK)' } });
    try { await this.client.send(new TransactWriteCommand({ TransactItems: actions })); }
    catch (error) {
      if (error instanceof Error && ['TransactionCanceledException', 'TransactionConflictException', 'ConditionalCheckFailedException'].includes(error.name)) throw new DeliveryTransactionConflict();
      throw error;
    }
  }
}
