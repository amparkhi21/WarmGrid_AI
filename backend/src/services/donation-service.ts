import { createHash, randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import type { AuthContext } from '../auth/types';
import { normalizeRole } from '../auth/roles';
import { createDynamoDBDocumentClient } from '../config/dynamodb';
import type { Environment } from '../config/env';
import { auditLogSchema, donationSchema, inventoryId, inventorySchema, type Donation, type Inventory } from '../models/entities';
import { DonationRepository, DonationTransactionConflict, type DonationChange, type DonationResult, type DonationStore } from '../repositories/donation-repository';
import { AppError } from '../utils/app-error';
import type { CreateDonationInput, DonationQuery, InventoryQuery, MovementQuery } from '../validators/donations';
import { OrganizationIsolationError } from '../repositories/entity-repository';

// Fingerprints are insensitive to object key order, after Zod normalization.
export function requestFingerprint(value: unknown): string {
  const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, canonical(x)])) : v;
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}
const conflict = () => new AppError(409, 'DONATION_CONFLICT', 'Donation or related data changed; reload and retry');
const unavailable = () => new AppError(404, 'RESOURCE_UNAVAILABLE', 'Resource unavailable');
const cursorSchema = z.object({ scope: z.string(), cursor: z.string().min(1).max(4096) }).strict();
export class DonationService {
  private factory: ((org: string) => DonationStore) | undefined;
  constructor(private readonly config: Environment, storeFor?: (org: string) => DonationStore) { this.factory = storeFor; }
  private store(actor: AuthContext) {
    if (!this.factory) {
      const client = createDynamoDBDocumentClient(this.config);
      this.factory = (org) => new DonationRepository(client, this.config.DYNAMODB_TABLE_NAME, org);
    }
    return this.factory(actor.organizationId);
  }
  private role(actor: AuthContext, admin = false) {
    if (actor.role !== 'NGO_ADMIN' && (admin || actor.role !== 'DONOR')) throw new AppError(403, 'FORBIDDEN', 'Access denied');
  }
  private async owned(store: DonationStore, actor: AuthContext, id: string) {
    const item = await store.repo('Donation').get(id);
    if (!item || (actor.role === 'DONOR' && item.donorId !== actor.userId)) throw unavailable();
    return item;
  }
  private async activeCentre(store: DonationStore, id: string) {
    const centre = await store.repo('CollectionCentre').get(id);
    if (!centre) throw unavailable();
    if (centre.status !== 'ACTIVE') throw new AppError(409, 'INACTIVE_CENTRE', 'Collection centre is inactive');
    return centre;
  }
  private async dto(store: DonationStore, item: Donation) {
    const centre = await store.repo('CollectionCentre').get(item.collectionCentreId);
    return { ...item, donorId: item.donorId ?? null, notes: item.notes ?? null, centre: centre?.name ?? null,
      status: item.status === 'PLEDGED' ? 'PENDING' : item.status, legacyStatus: item.status === 'PLEDGED' ? 'PLEDGED' : null,
      receivedAt: item.receivedAt ?? null, receivedBy: item.receivedBy ?? null, cancelledAt: item.cancelledAt ?? null };
  }
  private audits(actor: AuthContext, item: Donation, correlationId: string, inventory?: Inventory) {
    const actions = item.status === 'PENDING' ? ['DONATION_CREATED'] : item.status === 'CANCELLED' ? ['DONATION_CANCELLED'] : ['DONATION_RECEIVED', 'INVENTORY_INCREASED'];
    return actions.map((action) => auditLogSchema.parse({ id: randomUUID(), organizationId: actor.organizationId,
      actorUserId: actor.userId, action, targetType: action === 'INVENTORY_INCREASED' ? 'Inventory' : 'Donation',
      targetId: action === 'INVENTORY_INCREASED' ? inventory!.id : item.id, correlationId,
      createdAt: item.updatedAt, updatedAt: item.updatedAt, status: 'RECORDED', version: 1, isDemo: item.isDemo }));
  }
  private async idempotent(store: DonationStore, actor: AuthContext, operation: string, key: string | undefined,
    payload: unknown, work: () => Promise<{ result: DonationResult; change: DonationChange }>): Promise<DonationResult> {
    const id = key ? requestFingerprint([actor.organizationId, actor.userId, operation, key]) : undefined;
    const fingerprint = requestFingerprint(payload);
    const replay = async () => {
      const prior = id ? await store.replay(id) : undefined;
      if (prior && prior.fingerprint !== fingerprint) throw new AppError(409, 'IDEMPOTENCY_MISMATCH', 'Idempotency key was used with a different request');
      return prior?.result;
    };
    // Persistent result is checked on each retry, including after an ambiguous commit response.
    for (let attempt = 0; attempt < 12; attempt++) {
      const prior = await replay();
      if (prior) return prior;
      let prepared;
      try { prepared = await work(); }
      catch (error) {
        // A matching transaction may have committed between replay lookup and business reads.
        if (error instanceof AppError && error.statusCode === 409) { const committed = await replay(); if (committed) return committed; }
        throw error;
      }
      const { result, change } = prepared;
      if (id) change.idempotency = { id, fingerprint, result, createdAt: change.donation.updatedAt };
      try { await store.commit(change); return result; }
      catch (error) {
        if (!(error instanceof DonationTransactionConflict)) throw error;
        if (attempt === 11) throw conflict();
        await setTimeout(Math.min(5 * 2 ** attempt, 100) + Math.floor(Math.random() * 10));
      }
    }
    throw conflict();
  }
  async create(actor: AuthContext, input: CreateDonationInput, key: string | undefined, correlationId: string) {
    this.role(actor);
    if (actor.role === 'DONOR' && input.donorId !== undefined) throw new AppError(400, 'INVALID_REQUEST', 'Donor ownership is assigned by the server');
    const store = this.store(actor);
    return this.idempotent(store, actor, 'donations:create', key, input, async () => {
      await this.activeCentre(store, input.collectionCentreId);
      const donor = input.donorId ? await store.repo('User').get(input.donorId) : undefined;
      if (input.donorId && (!donor || donor.status !== 'ACTIVE' || normalizeRole(donor.role) !== 'DONOR')) throw new AppError(400, 'INVALID_DONOR', 'Select an active donor in your organization');
      const now = new Date().toISOString();
      const donation = donationSchema.parse({ ...input, id: randomUUID(), organizationId: actor.organizationId,
        donorId: donor?.id ?? actor.userId, donor: donor?.name ?? actor.profile.name,
        status: 'PENDING', createdAt: now, updatedAt: now, version: 1, isDemo: actor.profile.isDemo });
      return { result: { status: 201, record: await this.dto(store, donation) },
        change: { actor, donation, centreRequired: true, ...(donor ? { donor } : {}), audits: this.audits(actor, donation, correlationId) } };
    });
  }
  async get(actor: AuthContext, id: string) {
    this.role(actor); const store = this.store(actor); return this.dto(store, await this.owned(store, actor, id));
  }
  async receive(actor: AuthContext, id: string, key: string | undefined, correlationId: string) {
    this.role(actor, true); const store = this.store(actor);
    return this.idempotent(store, actor, `donations:receive:${id}`, key, {}, async () => {
      const current = await this.owned(store, actor, id);
      if (!['PENDING', 'PLEDGED'].includes(current.status)) throw conflict();
      await this.activeCentre(store, current.collectionCentreId);
      const stockId = inventoryId(current.collectionCentreId, current.resourceType);
      const before = await store.repo('Inventory').get(stockId);
      if (before && before.status !== 'ACTIVE') throw new AppError(409, 'INVENTORY_FROZEN', 'Inventory is frozen');
      const now = new Date().toISOString();
      const base = before ?? { id: stockId, organizationId: actor.organizationId, collectionCentreId: current.collectionCentreId,
        resourceType: current.resourceType, status: 'ACTIVE', availableQuantity: 0, reservedQuantity: 0, inTransitQuantity: 0,
        distributedQuantity: 0, receivedQuantity: 0, createdAt: now, updatedAt: now, version: 0, isDemo: current.isDemo };
      if (!Number.isSafeInteger(base.receivedQuantity + current.quantity) || !Number.isSafeInteger(base.version + 1)
        || !Number.isSafeInteger(current.version + 1)) throw new AppError(409, 'QUANTITY_OVERFLOW', 'Inventory accounting exceeds supported limits');
      const inventory = inventorySchema.parse({ ...base, availableQuantity: base.availableQuantity + current.quantity,
        receivedQuantity: base.receivedQuantity + current.quantity, version: base.version + 1, updatedAt: now });
      const donation = donationSchema.parse({ ...current, status: 'RECEIVED', receivedAt: now, receivedBy: actor.userId, updatedAt: now, version: current.version + 1 });
      return { result: { status: 200, record: await this.dto(store, donation) }, change: {
        actor, donation, expectedVersion: current.version, centreRequired: true, inventory,
        ...(before ? { inventoryVersion: before.version } : {}), audits: this.audits(actor, donation, correlationId, inventory),
        movement: { movementId: current.id, organizationId: actor.organizationId, centreId: current.collectionCentreId,
          resourceType: current.resourceType, movementType: 'DONATION_RECEIVED', quantity: current.quantity,
          donationId: id, actorId: actor.userId, timestamp: now, correlationId },
      } };
    });
  }
  async cancel(actor: AuthContext, id: string, correlationId: string) {
    this.role(actor); const store = this.store(actor), current = await this.owned(store, actor, id);
    if (!['PENDING', 'PLEDGED'].includes(current.status)) throw conflict();
    if (!Number.isSafeInteger(current.version + 1)) throw new AppError(409, 'QUANTITY_OVERFLOW', 'Donation version exceeds supported limits');
    const now = new Date().toISOString();
    const donation = donationSchema.parse({ ...current, status: 'CANCELLED', cancelledAt: now, updatedAt: now, version: current.version + 1 });
    try { await store.commit({ actor, donation, expectedVersion: current.version, centreRequired: false, audits: this.audits(actor, donation, correlationId) }); }
    catch (error) { if (error instanceof DonationTransactionConflict) throw conflict(); throw error; }
    return this.dto(store, donation);
  }
  private async page<T>(actor: AuthContext, kind: string, query: { cursor?: string | undefined },
    read: (cursor?: string) => Promise<{ items: T[]; cursor?: string }>, matches: (item: T) => boolean) {
    const { cursor, ...filters } = query;
    const scope = requestFingerprint([actor.organizationId, actor.userId, actor.role, kind, filters]);
    let underlying: string | undefined;
    if (cursor) {
      try { const decoded = cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
        if (decoded.scope !== scope) throw new Error(); underlying = decoded.cursor;
      } catch { throw new AppError(400, 'INVALID_CURSOR', 'Invalid pagination cursor'); }
    }
    try {
      const result = await read(underlying);
      return { items: result.items.filter(matches), nextCursor: result.cursor ? Buffer.from(JSON.stringify({ scope, cursor: result.cursor })).toString('base64url') : null };
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof OrganizationIsolationError || (error instanceof Error && error.message === 'Invalid pagination cursor')) throw new AppError(400, 'INVALID_CURSOR', 'Invalid pagination cursor');
      throw error;
    }
  }
  async list(actor: AuthContext, query: DonationQuery) {
    this.role(actor); const store = this.store(actor);
    const page = await this.page(actor, 'Donation', query, (cursor) => store.repo('Donation').list({ limit: query.limit, ...(cursor ? { cursor } : {}) }),
      (d) => (actor.role !== 'DONOR' || d.donorId === actor.userId)
        && (!query.status || (query.status === 'PENDING' ? ['PENDING', 'PLEDGED'].includes(d.status) : d.status === query.status))
        && (!query.collectionCentreId || d.collectionCentreId === query.collectionCentreId) && (!query.resourceType || d.resourceType === query.resourceType)
        && (!query.from || Date.parse(d.createdAt) >= Date.parse(query.from)) && (!query.to || Date.parse(d.createdAt) <= Date.parse(query.to)));
    return { ...page, items: await Promise.all(page.items.map((d) => this.dto(store, d))) };
  }
  private stockDto(item: Inventory) {
    const overrides = this.config.INVENTORY_LOW_STOCK_OVERRIDES ?? {};
    const threshold = overrides[`${item.collectionCentreId}:${item.resourceType}`] ?? overrides[item.resourceType] ?? this.config.INVENTORY_LOW_STOCK_DEFAULT ?? 10;
    return { ...item, totalReceivedQuantity: item.receivedQuantity, lastUpdatedAt: item.updatedAt, lowStockThreshold: threshold,
      lowStock: item.availableQuantity <= threshold, availability: item.availableQuantity > 0 ? 'AVAILABLE' : 'OUT_OF_STOCK' };
  }
  private stockMatches(item: Inventory, query: InventoryQuery) {
    const dto = this.stockDto(item);
    return (!query.collectionCentreId || item.collectionCentreId === query.collectionCentreId) && (!query.resourceType || item.resourceType === query.resourceType)
      && (!query.availability || dto.availability === query.availability) && (query.lowStock === undefined || dto.lowStock === query.lowStock);
  }
  async inventory(actor: AuthContext, query: InventoryQuery, lowOnly = false) {
    this.role(actor, true); const store = this.store(actor);
    const page = await this.page(actor, lowOnly ? 'LowStock' : 'Inventory', query,
      (cursor) => store.repo('Inventory').list({ limit: query.limit, ...(cursor ? { cursor } : {}) }),
      (item) => this.stockMatches(item, query) && (!lowOnly || this.stockDto(item).lowStock));
    return { ...page, items: page.items.map((item) => this.stockDto(item)) };
  }
  async summary(actor: AuthContext, query: InventoryQuery) {
    this.role(actor, true);
    if (query.cursor) throw new AppError(400, 'INVALID_REQUEST', 'Summary does not accept a cursor');
    const all = (await this.store(actor).repo('Inventory').all()).filter((item) => this.stockMatches(item, query));
    const totals = { availableQuantity: 0, reservedQuantity: 0, inTransitQuantity: 0, distributedQuantity: 0, totalReceivedQuantity: 0 };
    for (const item of all) for (const field of Object.keys(totals) as (keyof typeof totals)[]) {
      const n = totals[field] + (field === 'totalReceivedQuantity' ? item.receivedQuantity : item[field]);
      if (!Number.isSafeInteger(n)) throw new AppError(409, 'QUANTITY_OVERFLOW', 'Inventory summary exceeds supported limits');
      totals[field] = n;
    }
    return { totals: { ...totals, receivedQuantity: totals.totalReceivedQuantity }, recordCount: all.length };
  }
  async movements(actor: AuthContext, query: MovementQuery) {
    this.role(actor, true); const store = this.store(actor);
    return this.page(actor, 'InventoryMovement', query, (cursor) => store.movements(query.limit, cursor),
      (m) => (!query.collectionCentreId || m.centreId === query.collectionCentreId) && (!query.resourceType || m.resourceType === query.resourceType)
        && (!query.donationId || m.donationId === query.donationId) && (!query.allocationId || m.allocationId === query.allocationId) && (!query.deliveryId || m.deliveryId === query.deliveryId) && (!query.movementType || m.movementType === query.movementType)
        && (!query.from || Date.parse(m.timestamp) >= Date.parse(query.from)) && (!query.to || Date.parse(m.timestamp) <= Date.parse(query.to)));
  }
  async eligibleCentres(actor: AuthContext, query: { limit: number; cursor?: string | undefined }) {
    this.role(actor); const store = this.store(actor);
    const page = await this.page(actor, 'EligibleCentres', query,
      (cursor) => store.repo('CollectionCentre').list({ limit: query.limit, ...(cursor ? { cursor } : {}) }), (c) => c.status === 'ACTIVE');
    return { ...page, items: page.items.map(({ id, name, area, city, state, address, lat, lng }) => ({ id, name, area, city: city ?? null, state: state ?? null, address: address ?? null, lat, lng })) };
  }
}
