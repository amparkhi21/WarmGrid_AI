import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { entitySchemas, type EntityType } from '../models/entities';
import { createRepositories } from '../repositories';
import { EntityRepository } from '../repositories/entity-repository';
import { buildDemoData, DEMO_ORGANIZATION_ID } from './demo-data';

export async function verifyDemoData(client: DynamoDBDocumentClient, table: string) {
  const repos = createRepositories(client, table, DEMO_ORGANIZATION_ID);
  const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(`Demo verification failed: ${message}`); };
  const counts: Partial<Record<EntityType, number>> = {};
  for (const type of Object.keys(entitySchemas) as EntityType[]) {
    const all = await new EntityRepository(client, table, DEMO_ORGANIZATION_ID, type).all();
    const expected = buildDemoData().filter((record) => record.type === type);
    counts[type] = all.filter((record) => record.isDemo).length;
    assert(expected.every(({ entity }) => all.some((record) => record.id === entity.id && record.isDemo)), `missing ${type} demo records`);
  }
  const [centres, shelters, users, volunteers, inventory, donations, allocations, deliveries, audits] = await Promise.all([
    repos.collectionCentres.all(), repos.shelters.all(), repos.users.all(), repos.volunteers.all(), repos.inventory.all(),
    repos.donations.all(), repos.allocations.all(), repos.deliveries.all(), repos.auditLogs.all(),
  ]);
  const has = (items: { id: string }[], id: string) => items.some((item) => item.id === id);
  for (const v of volunteers) assert(has(users, v.userId), `volunteer ${v.id} user reference`);
  for (const d of donations) assert(has(centres, d.collectionCentreId), `donation ${d.id} centre reference`);
  for (const a of allocations) {
    const stock = inventory.find((item) => item.id === a.inventoryId);
    assert(has(shelters, a.shelterId) && stock && stock.collectionCentreId === a.collectionCentreId && stock.resourceType === a.resourceType, `allocation ${a.id} references`);
  }
  for (const stock of inventory) {
    assert(has(centres, stock.collectionCentreId), `inventory ${stock.id} centre reference`);
    const received = donations.filter((d) => d.status === 'RECEIVED' && d.collectionCentreId === stock.collectionCentreId && d.resourceType === stock.resourceType).reduce((sum, d) => sum + d.quantity, 0);
    const sum = (status: string) => allocations.filter((a) => a.inventoryId === stock.id && a.status === status).reduce((n, a) => n + a.quantity, 0);
    assert(stock.receivedQuantity === received && stock.reservedQuantity === sum('RESERVED') + sum('APPROVED')
      && stock.inTransitQuantity === sum('IN_TRANSIT') && stock.distributedQuantity === sum('DELIVERED'), `inventory ${stock.id} ledger balance`);
  }
  const seenAllocations = new Set<string>(), busyVolunteers = new Set<string>();
  for (const d of deliveries) {
    const a = allocations.find((item) => item.id === d.allocationId);
    assert(a && a.quantity === d.quantity && a.shelterId === d.shelterId && a.collectionCentreId === d.collectionCentreId && a.resourceType === d.resourceType, `delivery ${d.id} allocation reference`);
    assert(!seenAllocations.has(d.allocationId), `duplicate delivery for allocation ${d.allocationId}`); seenAllocations.add(d.allocationId);
    const allocationStatus = { Pending: ['RESERVED', 'APPROVED'], PENDING: ['APPROVED', 'RESERVED'], CLAIMED: ['APPROVED', 'RESERVED'],
      PICKED_UP: ['IN_TRANSIT'], IN_TRANSIT: ['IN_TRANSIT'], FAILED: ['IN_TRANSIT'], RETURNED: ['CANCELLED'], 'In transit': ['IN_TRANSIT'], Delivered: ['DELIVERED'], DELIVERED: ['DELIVERED'], CANCELLED: ['CANCELLED'] };
    assert(a && allocationStatus[d.status].includes(a.status), `delivery ${d.id} status`);
    if (['In transit', 'IN_TRANSIT', 'Delivered', 'DELIVERED', 'CLAIMED', 'PICKED_UP'].includes(d.status)) assert(d.volunteerId, `delivery ${d.id} needs volunteer`);
    if (d.volunteerId) {
      const volunteer = volunteers.find((v) => v.id === d.volunteerId);
      assert(volunteer, `delivery ${d.id} volunteer reference`);
      if (!['Delivered', 'DELIVERED', 'CANCELLED', 'RETURNED'].includes(d.status)) {
        assert(volunteer?.status === 'BUSY' && !busyVolunteers.has(d.volunteerId), `delivery ${d.id} claim consistency`);
        busyVolunteers.add(d.volunteerId);
      }
    }
  }
  for (const shelter of shelters) {
    const received = allocations.filter((a) => a.shelterId === shelter.id && a.resourceType === 'BLANKET' && a.status === 'DELIVERED').reduce((sum, a) => sum + a.quantity, 0);
    const recordedBlankets = shelter.requirements?.find((r) => r.resourceType === 'BLANKET');
    assert(shelter.received === (recordedBlankets?.availableQuantity ?? received), `shelter ${shelter.id} received blankets`);
  }
  for (const a of audits) {
    assert(has(users, a.actorUserId), `audit ${a.id} actor reference`);
    assert(a.targetType in entitySchemas && await new EntityRepository(client, table, DEMO_ORGANIZATION_ID, a.targetType as EntityType).get(a.targetId), `audit ${a.id} target reference`);
  }
  return { organizationId: DEMO_ORGANIZATION_ID, counts,
    totals: inventory.reduce((sum, item) => ({ received: sum.received + item.receivedQuantity,
      available: sum.available + item.availableQuantity, reserved: sum.reserved + item.reservedQuantity,
      inTransit: sum.inTransit + item.inTransitQuantity, distributed: sum.distributed + item.distributedQuantity,
    }), { received: 0, available: 0, reserved: 0, inTransit: 0, distributed: 0 }),
  };
}
