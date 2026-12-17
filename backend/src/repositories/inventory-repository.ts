import { TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { type Allocation, parseEntity, quantitySchema } from '../models/entities';
import { EntityRepository, RecordConflictError } from './entity-repository';
import { entityKey, toItem } from './keys';

export class InventoryRepository extends EntityRepository<'Inventory'> {
  constructor(client: DynamoDBDocumentClient, table: string, organizationId: string) {
    super(client, table, organizationId, 'Inventory');
  }

  // Atomic stock reservation + allocation creation. No business HTTP workflow yet.
  async reserve(allocationInput: Allocation, expectedVersion: number) {
    const allocation = parseEntity('Allocation', allocationInput);
    quantitySchema.min(1).parse(expectedVersion);
    if (allocation.organizationId !== this.organizationId || allocation.status !== 'RESERVED'
      || allocation.version !== 1 || allocation.deletedAt || allocation.createdAt !== allocation.updatedAt) {
      throw new Error('Invalid reservation allocation');
    }
    const current = await this.get(allocation.inventoryId);
    if (!current || current.version !== expectedVersion || current.status !== 'ACTIVE'
      || current.resourceType !== allocation.resourceType || current.collectionCentreId !== allocation.collectionCentreId) {
      throw new RecordConflictError('Inventory missing, frozen, mismatched or stale');
    }
    const next = this.validate({ ...current, version: expectedVersion + 1, updatedAt: new Date().toISOString(),
      availableQuantity: current.availableQuantity - allocation.quantity,
      reservedQuantity: current.reservedQuantity + allocation.quantity,
    });
    await this.client.send(new TransactWriteCommand({ TransactItems: [
      { Put: { TableName: this.tableName, Item: toItem('Inventory', next),
        ConditionExpression: '#v = :v AND availableQuantity >= :qty AND attribute_not_exists(deletedAt)',
        ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':v': expectedVersion, ':qty': allocation.quantity },
      } },
      { Put: { TableName: this.tableName, Item: toItem('Allocation', allocation), ConditionExpression: 'attribute_not_exists(PK)' } },
      { ConditionCheck: { TableName: this.tableName, Key: entityKey(this.organizationId, 'Shelter', allocation.shelterId),
        ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(deletedAt)',
      } },
    ] }));
    return next;
  }
}
