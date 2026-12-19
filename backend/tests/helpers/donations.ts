import { vi } from 'vitest';
import { createApp } from '../../src/app';
import { type EntityType } from '../../src/models/entities';
import type { InventoryMovement } from '../../src/models/inventory-movement';
import { DonationTransactionConflict, type DonationChange, type DonationStore, type IdempotencyRecord } from '../../src/repositories/donation-repository';
import { DonationService } from '../../src/services/donation-service';
import { cognitoConfig } from './auth';
import { managementFixture } from './management';

export const donationBody = (overrides: Record<string, unknown> = {}) => ({ collectionCentreId: 'CC-1', resourceType: 'BLANKET', quantity: 50, ...overrides });
export function donationFixture(overrides: NodeJS.ProcessEnv = {}) {
  const base = managementFixture(), config = cognitoConfig({ AUTH_RATE_LIMIT_PER_MINUTE: '6000', ...overrides });
  const movements: InventoryMovement[] = [], replays = new Map<string, IdempotencyRecord>();
  const commit = vi.fn(async (c: DonationChange) => {
    const org = c.actor.organizationId, before = base.get('Donation', c.donation.id, org);
    if (c.expectedVersion === undefined ? !!before : before?.version !== c.expectedVersion || !['PENDING', 'PLEDGED'].includes(before!.status)) throw new DonationTransactionConflict();
    if (c.inventory) {
      const stock = base.get('Inventory', c.inventory.id, org);
      if (stock?.version !== c.inventoryVersion) throw new DonationTransactionConflict();
    }
    if (c.idempotency && replays.has(c.idempotency.id)) throw new DonationTransactionConflict();
    base.set('Donation', c.donation);
    if (c.inventory) base.set('Inventory', c.inventory);
    if (c.movement) movements.push(structuredClone(c.movement));
    for (const audit of c.audits) base.set('AuditLog', audit);
    if (c.idempotency) replays.set(c.idempotency.id, structuredClone(c.idempotency));
  });
  const factory = (org: string): DonationStore => ({
    repo<K extends EntityType>(type: K) {
      return { get: async (id: string) => base.get(type, id, org), all: async () => base.all(org, type),
        list: async (opts = {}) => {
          const all = base.all(org, type).filter((r) => !opts.cursor || r.id > opts.cursor), items = all.slice(0, opts.limit ?? 25);
          return { items, ...(all.length > items.length ? { cursor: items.at(-1)!.id } : {}) };
        } };
    }, replay: async (id) => structuredClone(replays.get(id)),
    movements: async (limit, cursor) => {
      const all = movements.filter((m) => m.organizationId === org), start = Number(cursor ?? 0), items = all.slice(start, start + limit);
      return { items, ...(start + limit < all.length ? { cursor: String(start + limit) } : {}) };
    }, commit,
  });
  const service = new DonationService(config, factory);
  return { ...base, service, commit, movements, replays, factory,
    app: createApp(config, base.logger, base.serviceAuth, undefined, service) };
}
