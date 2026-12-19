import { vi } from 'vitest';
import { createApp } from '../../src/app';
import { type EntityType } from '../../src/models/entities';
import type { InventoryMovement } from '../../src/models/inventory-movement';
import { AllocationTransactionConflict, type AllocationChange, type AllocationStore } from '../../src/repositories/allocation-repository';
import type { IdempotencyRecord } from '../../src/repositories/donation-repository';
import { AllocationService } from '../../src/services/allocation-service';
import { cognitoConfig } from './auth';
import { managementFixture } from './management';

export const allocationBody = (fields: Record<string, unknown> = {}) => ({ shelterId: 'SH-ALLOCATION', collectionCentreId: 'CC-ALLOCATION', resourceType: 'BLANKET', quantity: 50, ...fields });
export function allocationFixture() {
  const base = managementFixture(), config = cognitoConfig({ AUTH_RATE_LIMIT_PER_MINUTE: '6000' });
  const sourceShelter = base.get('Shelter', 'SH-105')!, sourceCentre = base.get('CollectionCentre', 'CC-1')!, sourceStock = base.get('Inventory', 'CC-1_BLANKET')!;
  base.set('Shelter', { ...sourceShelter, id: 'SH-ALLOCATION', needed: 100, received: 0, requirementVersion: 1 });
  base.set('CollectionCentre', { ...sourceCentre, id: 'CC-ALLOCATION' });
  base.set('Inventory', { ...sourceStock, id: 'CC-ALLOCATION_BLANKET', collectionCentreId: 'CC-ALLOCATION', receivedQuantity: 100, availableQuantity: 100, reservedQuantity: 0, inTransitQuantity: 0, distributedQuantity: 0 });
  const movements: InventoryMovement[] = [], replays = new Map<string, IdempotencyRecord>(), revisions = new Map<string, number>();
  const commit = vi.fn(async (c: AllocationChange) => {
    const org = c.actor.organizationId, current = base.get('Allocation', c.allocation.id, org);
    if (c.before ? current?.version !== c.before.version || current?.status !== c.before.status : !!current) throw new AllocationTransactionConflict();
    if ((revisions.get(c.shelter.id) ?? 0) !== c.workRevision || base.get('Shelter', c.shelter.id, org)?.version !== c.shelter.version
      || base.get('CollectionCentre', c.centre.id, org)?.version !== c.centre.version) throw new AllocationTransactionConflict();
    if (c.inventory && base.get('Inventory', c.inventory.id, org)?.version !== c.inventoryVersion) throw new AllocationTransactionConflict();
    if (c.delivery) {
      const previous = base.get('Delivery', c.delivery.id, org);
      if (c.deliveryBefore ? previous?.version !== c.deliveryBefore.version || previous?.volunteerId !== undefined : !!previous) throw new AllocationTransactionConflict();
    }
    if (c.idempotency && replays.has(c.idempotency.id)) throw new AllocationTransactionConflict();
    base.set('Allocation', c.allocation); if (c.inventory) base.set('Inventory', c.inventory);
    if (c.delivery) base.set('Delivery', c.delivery); if (c.movement) movements.push(structuredClone(c.movement));
    for (const a of c.audits) base.set('AuditLog', a);
    if (c.idempotency) replays.set(c.idempotency.id, structuredClone(c.idempotency));
    revisions.set(c.shelter.id, c.workRevision + 1);
  });
  const factory = (org: string): AllocationStore => ({
    repo<K extends EntityType>(type: K) { return {
      get: async (id) => base.get(type, id, org), all: async () => base.all(org, type),
      list: async (opts = {}) => {
        const all = base.all(org, type).filter((r) => !opts.cursor || r.id > opts.cursor), items = all.slice(0, opts.limit ?? 25);
        return { items, ...(all.length > items.length ? { cursor: items.at(-1)!.id } : {}) };
      },
    }; },
    work: async (id) => ({ revision: revisions.get(id) ?? 0, allocations: base.all(org, 'Allocation'), deliveries: base.all(org, 'Delivery') }),
    replay: async (id) => structuredClone(replays.get(id)), commit,
  });
  const service = new AllocationService(config, factory);
  return { ...base, management: base.service, service, commit, factory, movements, replays, revisions,
    app: createApp(config, base.logger, base.serviceAuth, base.service, undefined, service) };
}
