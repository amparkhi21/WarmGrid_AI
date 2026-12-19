import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import type { AuthContext } from '../auth/types';
import { createDynamoDBDocumentClient } from '../config/dynamodb';
import type { Environment } from '../config/env';
import { allocationSchema, auditLogSchema, deliverySchema, inventoryId, inventorySchema, type Allocation, type Inventory, type Shelter } from '../models/entities';
import { AllocationRepository, AllocationTransactionConflict, type AllocationChange, type AllocationStore, type AllocationWork } from '../repositories/allocation-repository';
import type { DonationResult } from '../repositories/donation-repository';
import { OrganizationIsolationError } from '../repositories/entity-repository';
import { toFrontendAllocation } from '../integrations/frontend-dto';
import { AppError } from '../utils/app-error';
import type { AllocationQuery, ApproveAllocationInput, CreateAllocationInput, DecideAllocationInput } from '../validators/allocations';
import { requestFingerprint } from './donation-service';
import { calculateShortages } from './management-calculations';
import { allocationReviews, commitmentIntegrity, linkedDeliveries, matchingDelivery, releaseEligible, requirementRevision } from './allocation-calculations';
import { workFingerprint } from './ai-snapshot';

const unavailable = () => new AppError(404, 'RESOURCE_UNAVAILABLE', 'Resource unavailable');
function fail(code: string, message: string): never { throw new AppError(409, code, message); }
const cursorSchema = z.object({ scope: z.string(), cursor: z.string().min(1).max(4096) }).strict();
export type TrustedRecommendationSource = 'MANUAL' | 'AI';
export interface AIProposalGuard { expiresAt: number; shelterVersion: number; centreVersion: number; inventoryVersion: number; requirementVersion: number; workFingerprint: string }

export class AllocationService {
  private factory: ((org: string) => AllocationStore) | undefined;
  constructor(private readonly config: Environment, storeFor?: (org: string) => AllocationStore) { this.factory = storeFor; }
  private store(actor: AuthContext) {
    if (!this.factory) { const client = createDynamoDBDocumentClient(this.config);
      this.factory = (org) => new AllocationRepository(client, this.config.DYNAMODB_TABLE_NAME, org); }
    return this.factory(actor.organizationId);
  }
  private role(actor: AuthContext, write = false) {
    if (actor.role !== 'NGO_ADMIN' && (write || actor.role !== 'SHELTER_MANAGER')) throw new AppError(403, 'FORBIDDEN', 'Access denied');
  }
  private next(version: number) {
    if (!Number.isSafeInteger(version + 1)) fail('QUANTITY_OVERFLOW', 'Record version exceeds supported limits');
    return version + 1;
  }
  private async load(store: AllocationStore, id: string) { const a = await store.repo('Allocation').get(id); if (!a) throw unavailable(); return a; }
  private async parents(store: AllocationStore, actor: AuthContext, a: Pick<Allocation, 'shelterId' | 'collectionCentreId'>, active = false) {
    const shelter = await store.repo('Shelter').get(a.shelterId);
    if (!shelter || (actor.role === 'SHELTER_MANAGER' && shelter.assignedManagerId !== actor.userId)) throw unavailable();
    const centre = await store.repo('CollectionCentre').get(a.collectionCentreId);
    if (!centre) throw unavailable();
    if (active && shelter.status !== 'ACTIVE') fail('INACTIVE_SHELTER', 'Shelter is inactive');
    if (active && centre.status !== 'ACTIVE') fail('INACTIVE_CENTRE', 'Collection centre is inactive');
    return { shelter, centre };
  }
  private version(a: Allocation, expected: number) { if (a.version !== expected) fail('STALE_VERSION', 'Allocation version changed; reload before retrying'); }
  private proposed(a: Allocation) {
    if (['APPROVED', 'RESERVED'].includes(a.status)) fail('ALLOCATION_ALREADY_APPROVED', 'Allocation is already approved');
    if (a.status === 'CANCELLED') fail('ALLOCATION_ALREADY_CANCELLED', 'Allocation is already cancelled');
    if (a.status !== 'PROPOSED') fail('INVALID_ALLOCATION_TRANSITION', 'Allocation is not a proposal');
  }
  private stockReference(a: Allocation) {
    if (a.inventoryId !== inventoryId(a.collectionCentreId, a.resourceType)) fail('ALLOCATION_REVIEW_REQUIRED', 'Allocation inventory dimensions require review');
  }
  private audits(actor: AuthContext, a: Allocation, correlationId: string, actions: string[]) {
    return actions.map((action) => {
      const stock = ['STOCK_RESERVED', 'RESERVATION_RELEASED'].includes(action), delivery = action.startsWith('DELIVERY_');
      return auditLogSchema.parse({ id: randomUUID(), organizationId: actor.organizationId, actorUserId: actor.userId,
        action, targetType: stock ? 'Inventory' : delivery ? 'Delivery' : 'Allocation',
        targetId: stock ? a.inventoryId : delivery ? a.deliveryId : a.id, correlationId,
        createdAt: a.updatedAt, updatedAt: a.updatedAt, version: 1, isDemo: a.isDemo, status: 'RECORDED' });
    });
  }
  private dto(a: Allocation, shelter: Shelter, work: Pick<AllocationWork, 'allocations' | 'deliveries'>, centreName: string) {
    const review = allocationReviews(shelter, [...work.allocations.filter((row) => row.id !== a.id), a], work.deliveries).get(a.id)!;
    return { ...a, ...toFrontendAllocation(a, shelter), allocationId: a.id, centreId: a.collectionCentreId, centre: centreName,
      status: a.status === 'RESERVED' ? 'APPROVED' : a.status, legacyStatus: a.status === 'RESERVED' ? 'RESERVED' : null,
      priorityScore: a.priorityScore ?? null, recommendationSource: a.recommendationSource ?? null, explanation: a.explanation ?? null,
      createdBy: a.createdBy ?? null, approvedBy: a.approvedBy ?? null, approvedAt: a.approvedAt ?? null,
      cancelledAt: a.cancelledAt ?? null, cancellationReason: a.cancellationReason ?? null,
      requirementVersion: a.requirementVersion ?? null, inventoryVersion: a.inventoryVersion ?? null,
      deliveryId: a.deliveryId ?? linkedDeliveries(a, work.deliveries)[0]?.id ?? null, review,
      reviewRequired: review.reviewRequired, suggestedReleaseQuantity: review.suggestedReleaseQuantity,
      suggestedReassignmentQuantity: review.suggestedReassignmentQuantity };
  }
  private async execute(store: AllocationStore, actor: AuthContext, operation: string, key: string | undefined, payload: unknown,
    prepare: () => Promise<{ result: DonationResult; change: AllocationChange }>) {
    const id = key ? requestFingerprint([actor.organizationId, actor.userId, operation, key]) : undefined;
    const fingerprint = requestFingerprint(payload);
    const replay = async () => {
      const prior = id ? await store.replay(id) : undefined;
      if (prior && prior.fingerprint !== fingerprint) fail('IDEMPOTENCY_MISMATCH', 'Idempotency key was used with another payload');
      return prior?.result;
    };
    for (let attempt = 0; attempt < 12; attempt++) {
      const prior = await replay(); if (prior) return prior;
      let prepared;
      try { prepared = await prepare(); }
      catch (error) { if (error instanceof AppError && error.statusCode === 409) { const won = await replay(); if (won) return won; } throw error; }
      const { result, change } = prepared;
      if (id) change.idempotency = { id, fingerprint, result, createdAt: change.allocation.updatedAt };
      try { await store.commit(change); return result; }
      catch (error) {
        if (!(error instanceof AllocationTransactionConflict)) throw error;
        if (attempt === 11) { const won = await replay(); if (won) return won; fail('ALLOCATION_CONFLICT', 'Allocation or related records changed; reload and retry'); }
        await setTimeout(Math.min(5 * 2 ** attempt, 100) + Math.floor(Math.random() * 10));
      }
    }
    throw new Error('Unreachable operation state');
  }
  // The source argument is internal-only. HTTP always uses MANUAL and strictly
  // rejects recommendationSource, actor, stock values and other trusted metadata.
  async propose(actor: AuthContext, input: CreateAllocationInput, key: string | undefined, correlationId: string, source: TrustedRecommendationSource = 'MANUAL', guard?: AIProposalGuard) {
    this.role(actor, true); const store = this.store(actor);
    return this.execute(store, actor, guard ? 'ai:allocations:create' : 'allocations:create', key, { ...input, source, ...(guard ? { guard } : {}) }, async () => {
      const { shelter, centre } = await this.parents(store, actor, input, true), work = await store.work(shelter.id);
      const stockId = inventoryId(centre.id, input.resourceType), stock = await store.repo('Inventory').get(stockId), now = new Date().toISOString();
      if (guard) {
        if (Date.now() > guard.expiresAt || shelter.version !== guard.shelterVersion || centre.version !== guard.centreVersion
          || requirementRevision(shelter) !== guard.requirementVersion || stock?.version !== guard.inventoryVersion
          || workFingerprint(work.allocations, work.deliveries, shelter.id) !== guard.workFingerprint) fail('AI_STALE_RECOMMENDATION', 'Recommendation is stale; request a new analysis');
        if (!stock || stock.status !== 'ACTIVE' || stock.availableQuantity < input.quantity) fail('INSUFFICIENT_STOCK', 'Insufficient available inventory');
        if (!commitmentIntegrity(shelter, work.allocations, work.deliveries, input.resourceType)) fail('ALLOCATION_REVIEW_REQUIRED', 'Existing commitments require review');
        const demand = calculateShortages(shelter, work.allocations, work.deliveries).find(r => r.resourceType === input.resourceType)!;
        if (demand.netUnmetDemand < input.quantity) fail('INSUFFICIENT_DEMAND', 'Quantity exceeds current net unmet shelter demand');
      }
      const allocation = allocationSchema.parse({ ...input, id: randomUUID(), organizationId: actor.organizationId,
        inventoryId: stockId, status: 'PROPOSED', createdBy: actor.userId, recommendationSource: source,
        requirementVersion: requirementRevision(shelter), inventoryVersion: stock?.version ?? 0,
        createdAt: now, updatedAt: now, version: 1, isDemo: actor.profile.isDemo });
      const result = { status: 201, record: this.dto(allocation, shelter, { ...work, allocations: [...work.allocations, allocation] }, centre.name) };
      return { result, change: { actor, allocation, shelter, centre, activeParents: true, workRevision: work.revision,
        ...(guard && stock ? { inventoryCheck: stock } : {}),
        audits: this.audits(actor, allocation, correlationId, ['ALLOCATION_CREATED']) } };
    });
  }
  async approve(actor: AuthContext, id: string, input: ApproveAllocationInput, key: string | undefined, correlationId: string) {
    this.role(actor, true); const store = this.store(actor);
    return this.execute(store, actor, `allocations:approve:${id}`, key, input, async () => {
      const before = await this.load(store, id); this.proposed(before); this.version(before, input.version);
      this.stockReference(before);
      const { shelter, centre } = await this.parents(store, actor, before, true), revision = requirementRevision(shelter);
      if (input.requirementVersion !== revision) fail('STALE_REQUIREMENT_VERSION', 'Read the latest shelter requirements before approving');
      if (before.requirementVersion !== revision && !input.acknowledgeRequirementChange) fail('ALLOCATION_REVIEW_REQUIRED', 'Requirements changed; an NGO administrator must explicitly acknowledge the current revision');
      const work = await store.work(shelter.id);
      if (!commitmentIntegrity(shelter, work.allocations, work.deliveries, before.resourceType)) fail('ALLOCATION_REVIEW_REQUIRED', 'Existing commitment and delivery records require review');
      if (linkedDeliveries(before, work.deliveries).length) fail('ALLOCATION_REVIEW_REQUIRED', 'Proposal already has a delivery record');
      const demand = calculateShortages(shelter, work.allocations, work.deliveries).find((r) => r.resourceType === before.resourceType)!;
      if (demand.netUnmetDemand < before.quantity) fail('INSUFFICIENT_DEMAND', 'Quantity exceeds current net unmet shelter demand');
      const stock = await store.repo('Inventory').get(before.inventoryId);
      if (!stock || stock.availableQuantity < before.quantity) fail('INSUFFICIENT_STOCK', 'Insufficient available inventory');
      if (stock.status !== 'ACTIVE') fail('INVENTORY_FROZEN', 'Inventory is frozen');
      const now = new Date().toISOString(), inventory = inventorySchema.parse({ ...stock, updatedAt: now, version: this.next(stock.version),
        availableQuantity: stock.availableQuantity - before.quantity, reservedQuantity: stock.reservedQuantity + before.quantity });
      const delivery = deliverySchema.parse({ id: `DL-${id}`, allocationId: id, organizationId: actor.organizationId,
        shelterId: before.shelterId, collectionCentreId: before.collectionCentreId, resourceType: before.resourceType, quantity: before.quantity,
        status: 'PENDING', version: 1, createdAt: now, updatedAt: now, isDemo: before.isDemo });
      const allocation = allocationSchema.parse({ ...before, status: 'APPROVED', approvedBy: actor.userId, approvedAt: now,
        updatedAt: now, version: this.next(before.version), requirementVersion: revision, inventoryVersion: inventory.version, deliveryId: delivery.id });
      const record = this.dto(allocation, shelter, { ...work, allocations: work.allocations.map((a) => a.id === id ? allocation : a), deliveries: [...work.deliveries, delivery] }, centre.name);
      return { result: { status: 200, record }, change: { actor, allocation, before, shelter, centre, activeParents: true, workRevision: work.revision,
        inventory, inventoryVersion: stock.version, delivery,
        movement: { movementId: `RESERVE_${id}`, allocationId: id, organizationId: actor.organizationId, centreId: centre.id,
          resourceType: before.resourceType, movementType: 'STOCK_RESERVED', quantity: before.quantity, actorId: actor.userId, timestamp: now, correlationId },
        audits: this.audits(actor, allocation, correlationId, ['ALLOCATION_APPROVED', 'STOCK_RESERVED', 'DELIVERY_CREATED']) } };
    });
  }
  async decide(actor: AuthContext, id: string, action: 'reject' | 'cancel', input: DecideAllocationInput, key: string | undefined, correlationId: string) {
    this.role(actor, true); const store = this.store(actor);
    return this.execute(store, actor, `allocations:${action}:${id}`, key, input, async () => {
      const before = await this.load(store, id);
      if (action === 'reject') this.proposed(before);
      else if (before.status === 'CANCELLED') fail('ALLOCATION_ALREADY_CANCELLED', 'Allocation is already cancelled');
      else if (!['PROPOSED', 'APPROVED', 'RESERVED'].includes(before.status)) fail('INVALID_ALLOCATION_TRANSITION', 'Only proposals or unclaimed approved allocations can be cancelled');
      this.version(before, input.version);
      const { shelter, centre } = await this.parents(store, actor, before), work = await store.work(shelter.id), now = new Date().toISOString();
      let inventory: Inventory | undefined, inventoryVersion: number | undefined;
      const linked = linkedDeliveries(before, work.deliveries);
      let deliveryBefore, delivery;
      const release = action === 'cancel' && ['APPROVED', 'RESERVED'].includes(before.status);
      if (release) {
        this.stockReference(before);
        if (linked.length !== 1 || !matchingDelivery(before, linked[0]!)) fail('ALLOCATION_REVIEW_REQUIRED', 'A unique matching pending delivery is required for cancellation');
        if (!releaseEligible(before, work.deliveries)) fail('DELIVERY_ALREADY_CLAIMED', 'Claimed, picked-up or in-transit deliveries require the delivery workflow');
        const stock = await store.repo('Inventory').get(before.inventoryId);
        if (!stock || stock.status !== 'ACTIVE' || stock.reservedQuantity < before.quantity) fail('ALLOCATION_REVIEW_REQUIRED', 'Reserved inventory requires review before release');
        inventoryVersion = stock.version;
        inventory = inventorySchema.parse({ ...stock, updatedAt: now, version: this.next(stock.version),
          availableQuantity: stock.availableQuantity + before.quantity, reservedQuantity: stock.reservedQuantity - before.quantity });
        deliveryBefore = linked[0]!;
        delivery = deliverySchema.parse({ ...deliveryBefore, status: 'CANCELLED', updatedAt: now, version: this.next(deliveryBefore.version) });
      }
      const allocation = allocationSchema.parse({ ...before, status: action === 'reject' ? 'REJECTED' : 'CANCELLED', updatedAt: now, version: this.next(before.version),
        ...(action === 'reject' ? { rejectedAt: now, rejectedBy: actor.userId, rejectionReason: input.reason }
          : { cancelledAt: now, cancelledBy: actor.userId, cancellationReason: input.reason }),
        ...(inventory ? { inventoryVersion: inventory.version, deliveryId: delivery!.id } : {}) });
      const record = this.dto(allocation, shelter, { ...work, allocations: work.allocations.map((a) => a.id === id ? allocation : a),
        deliveries: delivery ? work.deliveries.map((d) => d.id === delivery!.id ? delivery! : d) : work.deliveries }, centre.name);
      return { result: { status: 200, record }, change: { actor, allocation, before, shelter, centre, activeParents: false, workRevision: work.revision,
        ...(inventory ? { inventory, inventoryVersion: inventoryVersion!, delivery: delivery!, deliveryBefore: deliveryBefore!,
          movement: { movementId: `RELEASE_${id}`, allocationId: id, organizationId: actor.organizationId, centreId: centre.id,
            resourceType: before.resourceType, movementType: 'RESERVATION_RELEASED' as const, quantity: before.quantity, actorId: actor.userId, timestamp: now, correlationId } } : {}),
        audits: this.audits(actor, allocation, correlationId, [action === 'reject' ? 'ALLOCATION_REJECTED' : 'ALLOCATION_CANCELLED', ...(release ? ['RESERVATION_RELEASED', 'DELIVERY_CANCELLED'] : [])]) } };
    });
  }
  async get(actor: AuthContext, id: string) {
    this.role(actor); const store = this.store(actor), a = await this.load(store, id), { shelter, centre } = await this.parents(store, actor, a);
    return this.dto(a, shelter, await store.work(shelter.id), centre.name);
  }
  async validate(actor: AuthContext, id: string) {
    this.role(actor); const store = this.store(actor), a = await this.load(store, id), { shelter, centre } = await this.parents(store, actor, a);
    const work = await store.work(shelter.id), stock = await store.repo('Inventory').get(a.inventoryId);
    const shortage = calculateShortages(shelter, work.allocations, work.deliveries).find((r) => r.resourceType === a.resourceType)!;
    const dto = this.dto(a, shelter, work, centre.name), reasons: string[] = [];
    if (a.status !== 'PROPOSED') reasons.push('INVALID_ALLOCATION_TRANSITION');
    if (shelter.status !== 'ACTIVE') reasons.push('INACTIVE_SHELTER');
    if (centre.status !== 'ACTIVE') reasons.push('INACTIVE_CENTRE');
    if (a.requirementVersion !== requirementRevision(shelter)) reasons.push('STALE_REQUIREMENT_VERSION');
    if (shortage.netUnmetDemand < a.quantity) reasons.push('INSUFFICIENT_DEMAND');
    if (!stock || stock.availableQuantity < a.quantity) reasons.push('INSUFFICIENT_STOCK');
    if (stock?.status === 'FROZEN') reasons.push('INVENTORY_FROZEN');
    if (!commitmentIntegrity(shelter, work.allocations, work.deliveries, a.resourceType)) reasons.push('ALLOCATION_REVIEW_REQUIRED');
    return { allocationId: id, version: a.version, requirementVersion: requirementRevision(shelter), inventoryVersion: actor.role === 'NGO_ADMIN' ? stock?.version ?? null : null,
      availableInventoryQuantity: actor.role === 'NGO_ADMIN' ? stock?.availableQuantity ?? 0 : null, ...shortage, review: dto.review,
      eligibleForApproval: reasons.length === 0, canApprove: actor.role === 'NGO_ADMIN' && reasons.length === 0, reasons };
  }
  async list(actor: AuthContext, query: AllocationQuery, reviewOnly = false) {
    this.role(actor); const store = this.store(actor), { cursor, ...filters } = query;
    const scope = requestFingerprint([actor.organizationId, actor.userId, actor.role, reviewOnly, filters]);
    let underlying: string | undefined;
    if (cursor) {
      try { const decoded = cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
        if (decoded.scope !== scope) throw new Error(); underlying = decoded.cursor;
      } catch { throw new AppError(400, 'INVALID_CURSOR', 'Invalid pagination cursor'); }
    }
    let page;
    try { page = await store.repo('Allocation').list({ limit: query.limit, ...(underlying ? { cursor: underlying } : {}) }); }
    catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof OrganizationIsolationError || (error instanceof Error && error.message === 'Invalid pagination cursor')) throw new AppError(400, 'INVALID_CURSOR', 'Invalid pagination cursor');
      throw error;
    }
    const [allocations, deliveries] = await Promise.all([store.repo('Allocation').all(), store.repo('Delivery').all()]);
    const items = [];
    for (const candidate of page.items) {
      const a = await store.repo('Allocation').get(candidate.id); if (!a) continue;
      if ((query.status && (query.status === 'APPROVED' ? !['APPROVED', 'RESERVED'].includes(a.status) : a.status !== query.status))
        || (query.shelterId && a.shelterId !== query.shelterId) || (query.collectionCentreId && a.collectionCentreId !== query.collectionCentreId)
        || (query.resourceType && a.resourceType !== query.resourceType) || (query.from && Date.parse(a.createdAt) < Date.parse(query.from))
        || (query.to && Date.parse(a.createdAt) > Date.parse(query.to))) continue;
      const shelter = await store.repo('Shelter').get(a.shelterId);
      if (!shelter || (actor.role === 'SHELTER_MANAGER' && shelter.assignedManagerId !== actor.userId)) continue;
      const centre = await store.repo('CollectionCentre').get(a.collectionCentreId); if (!centre) continue;
      const dto = this.dto(a, shelter, { allocations: allocations.map((r) => r.id === a.id ? a : r), deliveries }, centre.name);
      if (!reviewOnly || dto.reviewRequired) items.push(dto);
    }
    return { items, nextCursor: page.cursor ? Buffer.from(JSON.stringify({ scope, cursor: page.cursor })).toString('base64url') : null };
  }
}
