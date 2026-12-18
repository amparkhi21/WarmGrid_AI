import { GetCommand, TransactWriteCommand, type DynamoDBDocumentClient, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import type { AuthContext } from '../auth/types';
import { EntityRepository } from './entity-repository';
import { entityKey, toItem } from './keys';
import { workFenceKey, type FacilityType } from './work-fences';
import { type AuditLog, type Entities, type EntityType, type User } from '../models/entities';
import { AppError } from '../utils/app-error';

export type ReadRepository<K extends EntityType> = Pick<EntityRepository<K>, 'get' | 'list' | 'all'>;
export interface ManagementChange<K extends FacilityType = FacilityType> {
  type: K; entity: Entities[K]; actor: AuthContext; audits: AuditLog[];
  expectedVersion?: number; manager?: User; fenceRevision?: number;
}
export interface ManagementStore {
  repo<K extends EntityType>(type: K): ReadRepository<K>;
  fence(type: FacilityType, id: string): Promise<number>;
  commit(change: ManagementChange): Promise<void>;
}

export class ManagementRepository implements ManagementStore {
  constructor(private readonly client: DynamoDBDocumentClient, private readonly table: string, private readonly org: string) {}
  repo<K extends EntityType>(type: K): ReadRepository<K> { return new EntityRepository(this.client, this.table, this.org, type); }
  async fence(type: FacilityType, id: string) {
    const { Item } = await this.client.send(new GetCommand({ TableName: this.table, Key: workFenceKey(this.org, type, id), ConsistentRead: true }));
    return Item?.revision as number | undefined ?? 0;
  }
  async commit(change: ManagementChange) {
    if (change.actor.organizationId !== this.org || change.entity.organizationId !== this.org) throw new Error('Organization mismatch');
    const creating = change.expectedVersion === undefined;
    const managerWrite = change.actor.role === 'SHELTER_MANAGER';
    const names: Record<string, string> = { '#v': 'version' };
    const values: Record<string, string | number> = { ':v': change.expectedVersion ?? 0 };
    if (managerWrite) values[':owner'] = change.actor.userId;
    const actions: NonNullable<TransactWriteCommandInput['TransactItems']> = [{ Put: {
      TableName: this.table, Item: toItem(change.type, change.entity),
      ConditionExpression: creating ? 'attribute_not_exists(PK)' : '#v = :v AND attribute_not_exists(deletedAt)' + (managerWrite ? ' AND assignedManagerId = :owner' : ''),
      ...(creating ? {} : { ExpressionAttributeNames: names, ExpressionAttributeValues: values }),
    } }];
    for (const audit of change.audits) actions.push({ Put: { TableName: this.table, Item: toItem('AuditLog', audit), ConditionExpression: 'attribute_not_exists(PK)' } });
    const role = managerWrite ? 'SHELTER_MANAGER' : 'NGO_ADMIN';
    const managerIsActor = change.manager?.id === change.actor.userId;
    actions.push({ ConditionCheck: {
      TableName: this.table, Key: entityKey(this.org, 'User', change.actor.userId),
      ConditionExpression: '#s = :active AND #r IN (:canonical, :legacy) AND organizationId = :org AND attribute_not_exists(deletedAt)' + (managerIsActor ? ' AND #v = :managerVersion' : ''),
      ExpressionAttributeNames: { '#s': 'status', '#r': 'role', ...(managerIsActor ? { '#v': 'version' } : {}) },
      ExpressionAttributeValues: { ':active': 'ACTIVE', ':canonical': role, ':legacy': managerWrite ? 'Shelter Manager' : 'NGO Admin', ':org': this.org,
        ...(managerIsActor ? { ':managerVersion': change.manager!.version } : {}) },
    } }, { ConditionCheck: {
      TableName: this.table, Key: entityKey(this.org, 'Organization', this.org),
      ConditionExpression: '#s = :active AND attribute_not_exists(deletedAt)',
      ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':active': 'ACTIVE' },
    } });
    if (change.manager && !managerIsActor) actions.push({ ConditionCheck: {
      TableName: this.table, Key: entityKey(this.org, 'User', change.manager.id),
      ConditionExpression: '#v = :v AND #s = :active AND #r IN (:canonical, :legacy) AND organizationId = :org AND attribute_not_exists(deletedAt)',
      ExpressionAttributeNames: { '#v': 'version', '#s': 'status', '#r': 'role' },
      ExpressionAttributeValues: { ':v': change.manager.version, ':active': 'ACTIVE', ':canonical': 'SHELTER_MANAGER', ':legacy': 'Shelter Manager', ':org': this.org },
    } });
    if (change.fenceRevision !== undefined) actions.push({ ConditionCheck: {
      TableName: this.table, Key: workFenceKey(this.org, change.type, change.entity.id),
      ConditionExpression: change.fenceRevision === 0 ? 'attribute_not_exists(PK)' : '#revision = :revision',
      ...(change.fenceRevision ? { ExpressionAttributeNames: { '#revision': 'revision' }, ExpressionAttributeValues: { ':revision': change.fenceRevision } } : {}),
    } });
    try { await this.client.send(new TransactWriteCommand({ TransactItems: actions })); }
    catch (error) {
      if (error instanceof Error && ['TransactionCanceledException', 'TransactionConflictException', 'ConditionalCheckFailedException'].includes(error.name)) {
        const reason = (error as { CancellationReasons?: { Code?: string }[] }).CancellationReasons?.[0]?.Code;
        throw new AppError(409, reason === 'ConditionalCheckFailed' ? (creating ? 'RESOURCE_EXISTS' : 'STALE_VERSION') : 'BUSINESS_CONFLICT',
          'Record or related data changed; reload and retry');
      }
      throw error;
    }
  }
}
