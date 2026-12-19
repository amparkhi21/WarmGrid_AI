import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { EntityRepository } from './entity-repository';
import { InventoryRepository } from './inventory-repository';
import { DeliveryRepository } from './delivery-repository';

export function createRepositories(client: DynamoDBDocumentClient, table: string, organizationId: string) {
  return {
    organizations: new EntityRepository(client, table, organizationId, 'Organization'),
    users: new EntityRepository(client, table, organizationId, 'User'),
    shelters: new EntityRepository(client, table, organizationId, 'Shelter'),
    collectionCentres: new EntityRepository(client, table, organizationId, 'CollectionCentre'),
    inventory: new InventoryRepository(client, table, organizationId),
    donations: new EntityRepository(client, table, organizationId, 'Donation'),
    volunteers: new EntityRepository(client, table, organizationId, 'Volunteer'),
    allocations: new EntityRepository(client, table, organizationId, 'Allocation'),
    deliveries: new DeliveryRepository(client, table, organizationId),
    auditLogs: new EntityRepository(client, table, organizationId, 'AuditLog'),
  };
}
