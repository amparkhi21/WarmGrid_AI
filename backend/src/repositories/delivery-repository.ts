import { TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { EntityRepository, RecordConflictError } from './entity-repository';
import { entityKey, toItem } from './keys';
import { idSchema, quantitySchema } from '../models/entities';
import { workFenceOperations } from './work-fences';

export class DeliveryRepository extends EntityRepository<'Delivery'> {
  constructor(client: DynamoDBDocumentClient, table: string, organizationId: string) {
    super(client, table, organizationId, 'Delivery');
  }

  // Two callers cannot claim the same pending delivery; one volunteer cannot be
  // assigned concurrent tasks through this method. Both records change together.
  async claim(id: string, volunteerId: string, expectedVersion: number) {
    idSchema.parse(volunteerId); quantitySchema.min(1).parse(expectedVersion);
    const current = await this.get(id);
    if (!current || current.version !== expectedVersion || current.status !== 'Pending' || current.volunteerId) {
      throw new RecordConflictError('Delivery unavailable or stale');
    }
    const next = this.validate({ ...current, volunteerId, version: expectedVersion + 1, updatedAt: new Date().toISOString() });
    await this.client.send(new TransactWriteCommand({ TransactItems: [
      ...workFenceOperations(this.tableName, this.organizationId, next, current),
      { Put: { TableName: this.tableName, Item: toItem('Delivery', next),
        ConditionExpression: '#v = :v AND attribute_not_exists(volunteerId) AND attribute_not_exists(deletedAt)',
        ExpressionAttributeNames: { '#v': 'version' }, ExpressionAttributeValues: { ':v': expectedVersion },
      } },
      { Update: { TableName: this.tableName, Key: entityKey(this.organizationId, 'Volunteer', volunteerId),
        UpdateExpression: 'SET #s = :busy, updatedAt = :now, #v = #v + :one, GSI1PK = :index',
        ConditionExpression: 'attribute_exists(PK) AND #s = :available AND attribute_not_exists(deletedAt)',
        ExpressionAttributeNames: { '#s': 'status', '#v': 'version' },
        ExpressionAttributeValues: { ':busy': 'BUSY', ':available': 'AVAILABLE', ':now': next.updatedAt, ':one': 1,
          ':index': `ORG#${this.organizationId}#TYPE#Volunteer#STATUS#BUSY` },
      } },
    ] }));
    return next;
  }
}
