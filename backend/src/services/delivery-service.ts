import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import type { AuthContext } from '../auth/types';
import { createDynamoDBDocumentClient } from '../config/dynamodb';
import type { Environment } from '../config/env';
import { allocationSchema, auditLogSchema, deliverySchema, inventoryId, inventorySchema, shelterSchema, volunteerSchema,
  type Allocation, type CollectionCentre, type Delivery, type Shelter, type Volunteer, type Entities, type EntityType } from '../models/entities';
import type { DonationResult } from '../repositories/donation-repository';
import { DeliveryWorkflowRepository, DeliveryTransactionConflict, type DeliveryChange, type DeliveryWorkflowStore, type DeliveryWork, type WorkflowEntity } from '../repositories/delivery-workflow-repository';
import { OrganizationIsolationError } from '../repositories/entity-repository';
import { AppError } from '../utils/app-error';
import { requestFingerprint } from './donation-service';
import { calculateShortages, safeQuantitySum, recordedRequirements } from './management-calculations';
import { commitmentIntegrity, linkedDeliveries, matchingDelivery, requirementRevision } from './allocation-calculations';
import { deliveryReview, deliveryStatus, hasCustody, terminalDelivery } from './delivery-calculations';
import type { DeliveryAction, DeliveryConfirmation, DeliveryQuery, DeliveryReassignment, VolunteerQuery } from '../validators/deliveries';

function conflict(code: string, message: string): never { throw new AppError(409, code, message); }
const unavailable = () => new AppError(404, 'RESOURCE_UNAVAILABLE', 'Resource unavailable');
const forbidden = () => new AppError(403, 'FORBIDDEN', 'Access denied');
const nextVersion = (v: number) => safeQuantitySum([v, 1]);
const cursorSchema = z.object({ scope: z.string(), cursor: z.string().min(1).max(4096) }).strict();
type Context = { delivery: Delivery; allocation: Allocation; shelter: Shelter; centre: CollectionCentre };
export type DeliveryOperation = 'claim' | 'unclaim' | 'pickup' | 'start-transit' | 'complete' | 'fail' | 'return' | 'reassign';

export class DeliveryService {
  private factory: ((org: string) => DeliveryWorkflowStore) | undefined;
  constructor(private readonly config: Environment, storeFor?: (org: string) => DeliveryWorkflowStore) { this.factory = storeFor; }
  private store(actor: AuthContext) {
    if (!this.factory) { const client = createDynamoDBDocumentClient(this.config);
      this.factory = (org) => new DeliveryWorkflowRepository(client, this.config.DYNAMODB_TABLE_NAME, org); }
    return this.factory(actor.organizationId);
  }
  private roles(actor: AuthContext, roles: string[]) { if (!roles.includes(actor.role)) throw forbidden(); }
  private async ownVolunteer(store: DeliveryWorkflowStore, actor: AuthContext) {
    this.roles(actor, ['VOLUNTEER']);
    const profiles = (await store.repo('Volunteer').all()).filter((v) => v.userId === actor.userId);
    if (!profiles.length) throw unavailable();
    if (profiles.length !== 1) conflict('VOLUNTEER_PROFILE_CONFLICT', 'Volunteer identity requires administrator review');
    return profiles[0]!;
  }
  private async context(store: DeliveryWorkflowStore, id: string): Promise<Context> {
    const delivery = await store.repo('Delivery').get(id); if (!delivery) throw unavailable();
    const [allocation, shelter, centre] = await Promise.all([store.repo('Allocation').get(delivery.allocationId),
      store.repo('Shelter').get(delivery.shelterId), store.repo('CollectionCentre').get(delivery.collectionCentreId)]);
    if (!allocation || !shelter || !centre) throw unavailable();
    if (!matchingDelivery(allocation, delivery) || allocation.inventoryId !== inventoryId(centre.id, delivery.resourceType)) conflict('DELIVERY_REVIEW_REQUIRED', 'Delivery references require review');
    return { delivery, allocation, shelter, centre };
  }
  private async access(store: DeliveryWorkflowStore, actor: AuthContext, c: Context, allowPending = true) {
    this.roles(actor, ['NGO_ADMIN', 'SHELTER_MANAGER', 'VOLUNTEER']);
    if (actor.role === 'SHELTER_MANAGER' && c.shelter.assignedManagerId !== actor.userId) throw unavailable();
    if (actor.role === 'VOLUNTEER') {
      const v = await this.ownVolunteer(store, actor);
      if (c.delivery.volunteerId !== v.id && !(allowPending && deliveryStatus(c.delivery) === 'PENDING' && !c.delivery.volunteerId)) throw unavailable();
    }
  }
  private dto(c: Context, work: DeliveryWork, minimal = false) {
    const d = c.delivery, review = deliveryReview(d, c.allocation, c.shelter, c.centre, work.allocations, work.deliveries);
    const summary = { id: d.id, deliveryId: d.id, resourceType: d.resourceType, quantity: d.quantity, status: deliveryStatus(d),
      version: d.version, destinationRevision: d.destinationRevision ?? 1,
      shelter: c.shelter.name, shelterId: d.shelterId, centreId: d.collectionCentreId, centre: c.centre.name,
      area: c.shelter.area, reviewRequired: review.reviewRequired };
    if (minimal) return { ...summary, eligible: !review.reviewRequired && ['APPROVED', 'RESERVED'].includes(c.allocation.status) && c.shelter.status === 'ACTIVE' && c.centre.status === 'ACTIVE' };
    return { ...d, ...summary, allocationId: d.allocationId, volunteer: d.volunteerId ?? 'Unassigned',
      originalShelterId: d.originalShelterId ?? d.shelterId, review, pickupRequestedAt: d.pickupRequestedAt ?? null,
      completionRequestedAt: d.completionRequestedAt ?? null, returnRequestedAt: d.returnRequestedAt ?? null,
      custodyStatus: d.custodyStatus ?? (hasCustody(d) ? 'WITH_VOLUNTEER' : deliveryStatus(d) === 'DELIVERED' ? 'DELIVERED' : 'AT_CENTRE'),
      destination: { id: c.shelter.id, name: c.shelter.name, area: c.shelter.area, address: c.shelter.address ?? null, lat: c.shelter.lat, lng: c.shelter.lng },
      collectionCentre: { id: c.centre.id, name: c.centre.name, address: c.centre.address ?? null, lat: c.centre.lat, lng: c.centre.lng } };
  }
  private volunteerDto(v: Volunteer, deliveries: Delivery[]) {
    const active = deliveries.filter((d) => d.volunteerId === v.id && !terminalDelivery(d));
    return { id: v.id, volunteerId: v.id, userId: v.userId, organizationId: v.organizationId, name: v.name,
      availability: v.status === 'INACTIVE' ? 'OFFLINE' : v.status, legacyStatus: v.status === 'INACTIVE' ? 'INACTIVE' : null,
      activeDeliveryId: v.activeDeliveryId ?? active[0]?.id ?? null,
      custodyDeliveryId: v.custodyDeliveryId ?? active.find(hasCustody)?.id ?? null,
      completedDeliveryCount: v.completedDeliveryCount ?? deliveries.filter((d) => d.volunteerId === v.id && deliveryStatus(d) === 'DELIVERED').length,
      availabilityAfterDelivery: v.availabilityAfterDelivery ?? 'AVAILABLE', createdAt: v.createdAt, updatedAt: v.updatedAt, version: v.version };
  }
  private assertVersion(d: Delivery, input: DeliveryAction) {
    if ((d.destinationRevision ?? 1) !== input.destinationRevision) conflict('STALE_DESTINATION', 'Destination changed; refresh delivery details');
    if (d.version !== input.version) conflict('STALE_VERSION', 'Delivery version changed; refresh delivery details');
  }
  private assertState(d: Delivery, allowed: string[]) {
    if (!allowed.includes(deliveryStatus(d))) conflict('INVALID_DELIVERY_TRANSITION', 'Delivery is not in an eligible state');
  }
  private async assigned(store: DeliveryWorkflowStore, c: Context, actor: AuthContext, requireSelf: boolean) {
    const id = c.delivery.volunteerId, v = id ? await store.repo('Volunteer').get(id) : undefined;
    if (!v) conflict('VOLUNTEER_ASSIGNMENT_CONFLICT', 'Current delivery assignment requires review');
    if (requireSelf && (actor.role !== 'VOLUNTEER' || v.userId !== actor.userId)) throw unavailable();
    if (v.activeDeliveryId && v.activeDeliveryId !== c.delivery.id) conflict('VOLUNTEER_ASSIGNMENT_CONFLICT', 'Volunteer assignment changed');
    if (v.custodyDeliveryId && v.custodyDeliveryId !== c.delivery.id) conflict('CUSTODY_CONFLICT', 'Volunteer has another custody record');
    if (v.status !== 'BUSY') conflict('VOLUNTEER_ASSIGNMENT_CONFLICT', 'Volunteer is not assigned as busy');
    if (hasCustody(c.delivery) && c.delivery.custodyStatus && c.delivery.custodyStatus !== 'WITH_VOLUNTEER') conflict('CUSTODY_CONFLICT', 'Physical custody requires review');
    return v;
  }
  private eligible(c: Context, work: DeliveryWork) {
    if (c.shelter.status !== 'ACTIVE' || c.centre.status !== 'ACTIVE') conflict('INACTIVE_FACILITY', 'Delivery facility is inactive');
    if (!commitmentIntegrity(c.shelter, work.allocations, work.deliveries, c.delivery.resourceType)
      || linkedDeliveries(c.allocation, work.deliveries).length !== 1
      || deliveryReview(c.delivery, c.allocation, c.shelter, c.centre, work.allocations, work.deliveries).reviewRequired) conflict('DELIVERY_REVIEW_REQUIRED', 'Destination or commitments require NGO review');
  }
  private async execute(store: DeliveryWorkflowStore, actor: AuthContext, operation: string, key: string | undefined, payload: unknown,
    prepare: () => Promise<{ result: DonationResult; change: DeliveryChange }>) {
    const id = key ? requestFingerprint([actor.organizationId, actor.userId, operation, key]) : undefined, fingerprint = requestFingerprint(payload);
    const replay = async () => {
      const p = id ? await store.replay(id) : undefined;
      if (p && p.fingerprint !== fingerprint) conflict('IDEMPOTENCY_MISMATCH', 'Idempotency key was used with another payload');
      return p?.result;
    };
    for (let attempt = 0; attempt < 12; attempt++) {
      const prior = await replay(); if (prior) return prior;
      let prepared;
      try { prepared = await prepare(); }
      catch (error) { if (error instanceof AppError && error.statusCode === 409) { const won = await replay(); if (won) return won; } throw error; }
      const { result, change } = prepared;
      if (id) change.idempotency = { id, fingerprint, result, createdAt: new Date().toISOString() };
      try { await store.commit(change); return result; }
      catch (error) {
        if (!(error instanceof DeliveryTransactionConflict)) throw error;
        if (attempt === 11) { const won = await replay(); if (won) return won; conflict('DELIVERY_CONFLICT', 'Related records changed; reload and retry'); }
        await setTimeout(Math.min(5 * 2 ** attempt, 100) + Math.floor(Math.random() * 10));
      }
    }
    throw new Error('Unreachable workflow');
  }
  async perform(actor: AuthContext, id: string, operation: DeliveryOperation,
    input: DeliveryAction & { confirm?: boolean; reason?: string; allocationVersion?: number; shelterId?: string; requirementVersion?: number },
    key: string | undefined, correlationId: string) {
    const permitted = operation === 'reassign' ? ['NGO_ADMIN'] : operation === 'complete' ? ['NGO_ADMIN', 'SHELTER_MANAGER', 'VOLUNTEER']
      : ['pickup', 'return'].includes(operation) ? ['NGO_ADMIN', 'VOLUNTEER'] : ['VOLUNTEER'];
    this.roles(actor, permitted); const store = this.store(actor);
    return this.execute(store, actor, `deliveries:${operation}:${id}`, key, input, async () => {
      const c = await this.context(store, id), before = c.delivery, state = deliveryStatus(before);
      if (operation !== 'claim') await this.access(store, actor, c, false);
      this.assertVersion(before, input);
      const target = operation === 'reassign' && input.shelterId ? await store.repo('Shelter').get(input.shelterId) : undefined;
      if (operation === 'reassign' && !target) throw unavailable();
      const work = await store.work([c.shelter.id, ...(target ? [target.id] : [])]), now = new Date().toISOString();
      const entries = new Map<string, WorkflowEntity>();
      const entity = (type: EntityType, original: Entities[EntityType], after?: Entities[EntityType], extra: Partial<WorkflowEntity> = {}) => {
        entries.set(`${type}:${original.id}`, { type, before: original, ...extra, ...(after ? { after } : {}) });
      };
      entity('Allocation', c.allocation); entity('Shelter', c.shelter); entity('CollectionCentre', c.centre);
      let d = deliverySchema.parse({ ...before, status: state, originalShelterId: before.originalShelterId ?? before.shelterId,
        destinationRevision: before.destinationRevision ?? 1, version: nextVersion(before.version), updatedAt: now });
      let allocation = c.allocation, shelter = c.shelter, volunteer: Volunteer | undefined;
      let event = '', movement: DeliveryChange['movement'], assignment: DeliveryChange['assignment'];
      const setVolunteer = (v: Volunteer, after?: Volunteer) => {
        volunteer = after ?? v; entity('Volunteer', v, after);
        assignment = { userId: v.userId, volunteerId: v.id, deliveryId: id, mode: 'hold' };
      };
      const freeVolunteer = (v: Volunteer, completed: boolean) => {
        const { activeDeliveryId: _active, custodyDeliveryId: _custody, ...rest } = v;
        const count = this.volunteerDto(v, work.deliveries).completedDeliveryCount;
        const after = volunteerSchema.parse({ ...rest, status: v.availabilityAfterDelivery ?? 'AVAILABLE',
          completedDeliveryCount: completed ? nextVersion(count) : count, version: nextVersion(v.version), updatedAt: now });
        setVolunteer(v, after); assignment!.mode = 'release';
      };
      const stockMove = async (from: 'reservedQuantity' | 'inTransitQuantity', to: 'inTransitQuantity' | 'distributedQuantity' | 'availableQuantity', category: 'PICKED_UP' | 'DELIVERED' | 'RETURNED') => {
        const stock = await store.repo('Inventory').get(allocation.inventoryId);
        if (!stock || stock.status !== 'ACTIVE' || stock[from] < d.quantity) conflict('INSUFFICIENT_ACCOUNTED_STOCK', 'Accounted stock is unavailable or frozen');
        const after = inventorySchema.parse({ ...stock, [from]: stock[from] - d.quantity, [to]: safeQuantitySum([stock[to], d.quantity]), version: nextVersion(stock.version), updatedAt: now });
        entity('Inventory', stock, after, { minimum: { field: from, quantity: d.quantity } });
        movement = { movementId: `${category}_${requestFingerprint([actor.organizationId, id]).slice(0, 64)}`, organizationId: actor.organizationId,
          centreId: c.centre.id, resourceType: d.resourceType, quantity: d.quantity, movementType: category,
          allocationId: allocation.id, deliveryId: id, actorId: actor.userId, timestamp: now, correlationId };
        return after.version;
      };
      if (operation === 'claim') {
        this.assertState(before, ['PENDING']);
        if (before.volunteerId || !['APPROVED', 'RESERVED'].includes(allocation.status)) conflict('DELIVERY_UNAVAILABLE', 'Delivery is no longer eligible for claiming');
        this.eligible(c, work);
        const v = await this.ownVolunteer(store, actor);
        if (v.status !== 'AVAILABLE' || v.activeDeliveryId || v.custodyDeliveryId || await store.assignment(v.userId)
          || work.deliveries.some((r) => r.volunteerId === v.id && !terminalDelivery(r))) conflict('VOLUNTEER_BUSY', 'Volunteer is offline, inactive or already assigned');
        d = deliverySchema.parse({ ...d, status: 'CLAIMED', volunteerId: v.id, claimedAt: now, custodyStatus: 'AT_CENTRE' });
        setVolunteer(v, volunteerSchema.parse({ ...v, status: 'BUSY', activeDeliveryId: id, availabilityAfterDelivery: 'AVAILABLE', updatedAt: now, version: nextVersion(v.version) }));
        assignment!.mode = 'claim'; event = 'DELIVERY_CLAIMED';
      } else if (operation === 'unclaim') {
        this.assertState(before, ['CLAIMED']); const v = await this.assigned(store, c, actor, true);
        const { volunteerId: _v, claimedAt: _claimed, pickupRequestedBy: _p, pickupRequestedAt: _pa, ...rest } = d;
        d = deliverySchema.parse({ ...rest, status: 'PENDING', custodyStatus: 'AT_CENTRE' });
        freeVolunteer(v, false); event = 'DELIVERY_UNCLAIMED';
      } else if (operation === 'pickup' || operation === 'complete' || operation === 'return') {
        const allowed = operation === 'pickup' ? ['CLAIMED'] : operation === 'complete' ? ['IN_TRANSIT'] : ['FAILED'];
        this.assertState(before, allowed);
        const v = await this.assigned(store, c, actor, actor.role === 'VOLUNTEER');
        if (operation !== 'return') this.eligible(c, work);
        const expectedAllocation = operation === 'pickup' ? ['APPROVED', 'RESERVED'] : ['IN_TRANSIT'];
        if (!expectedAllocation.includes(allocation.status)) conflict('ALLOCATION_NOT_ELIGIBLE', 'Linked allocation state does not allow this operation');
        setVolunteer(v);
        const requestedBy = operation === 'pickup' ? before.pickupRequestedBy : operation === 'complete' ? before.completionRequestedBy : before.returnRequestedBy;
        if (actor.role === 'VOLUNTEER') {
          if (input.confirm) throw forbidden();
          if (requestedBy) conflict('CONFIRMATION_ALREADY_REQUESTED', 'Confirmation has already been requested');
          d = deliverySchema.parse({ ...d, ...(operation === 'pickup' ? { pickupRequestedBy: actor.userId, pickupRequestedAt: now }
            : operation === 'complete' ? { completionRequestedBy: actor.userId, completionRequestedAt: now } : { returnRequestedBy: actor.userId, returnRequestedAt: now }) });
          event = 'DELIVERY_CONFIRMATION_REQUESTED';
        } else {
          if (!input.confirm) throw new AppError(400, 'CONFIRMATION_REQUIRED', 'Explicit authorized physical handoff confirmation is required');
          if (requestedBy !== v.userId) conflict('CONFIRMATION_NOT_REQUESTED', 'Assigned volunteer must first request this confirmation');
          if (operation === 'pickup') {
            const inventoryVersion = await stockMove('reservedQuantity', 'inTransitQuantity', 'PICKED_UP');
            d = deliverySchema.parse({ ...d, status: 'PICKED_UP', pickedUpAt: now, custodyStatus: 'WITH_VOLUNTEER', confirmedBy: actor.userId });
            allocation = allocationSchema.parse({ ...allocation, status: 'IN_TRANSIT', inventoryVersion, updatedAt: now, version: nextVersion(allocation.version) });
            setVolunteer(v, volunteerSchema.parse({ ...v, activeDeliveryId: id, custodyDeliveryId: id, updatedAt: now, version: nextVersion(v.version) }));
            event = 'DELIVERY_PICKED_UP';
          } else if (operation === 'complete') {
            const inventoryVersion = await stockMove('inTransitQuantity', 'distributedQuantity', 'DELIVERED');
            if (!recordedRequirements(shelter).some(r => r.resourceType === d.resourceType)) conflict('MISSING_RESOURCE_REQUIREMENT', 'Record the resource requirement and current available quantity before confirming delivery');
            const requirements = recordedRequirements(shelter).map((r) => r.resourceType === d.resourceType ? { ...r, availableQuantity: safeQuantitySum([r.availableQuantity, d.quantity]) } : r);
            const blanket = requirements[0]!;
            shelter = shelterSchema.parse({ ...shelter, requirements, received: blanket.availableQuantity, needed: blanket.requiredQuantity,
              requirementVersion: nextVersion(requirementRevision(shelter)), version: nextVersion(shelter.version), updatedAt: now });
            entity('Shelter', c.shelter, shelter, actor.role === 'SHELTER_MANAGER' ? { managerId: actor.userId } : {});
            allocation = allocationSchema.parse({ ...allocation, status: 'DELIVERED', inventoryVersion, version: nextVersion(allocation.version), updatedAt: now });
            d = deliverySchema.parse({ ...d, status: 'DELIVERED', deliveredAt: now, custodyStatus: 'DELIVERED', confirmedBy: actor.userId });
            freeVolunteer(v, true); event = 'DELIVERY_COMPLETED';
          } else {
            const inventoryVersion = await stockMove('inTransitQuantity', 'availableQuantity', 'RETURNED');
            allocation = allocationSchema.parse({ ...allocation, status: 'CANCELLED', inventoryVersion, cancelledAt: now,
              cancelledBy: actor.userId, cancellationReason: 'Authorized physical return confirmed', version: nextVersion(allocation.version), updatedAt: now });
            d = deliverySchema.parse({ ...d, status: 'RETURNED', returnedAt: now, custodyStatus: 'RETURNED', confirmedBy: actor.userId });
            freeVolunteer(v, false); event = 'DELIVERY_RETURNED';
          }
        }
      } else if (operation === 'start-transit' || operation === 'fail') {
        this.assertState(before, operation === 'start-transit' ? ['PICKED_UP'] : ['PICKED_UP', 'IN_TRANSIT']);
        const v = await this.assigned(store, c, actor, true); setVolunteer(v);
        if (allocation.status !== 'IN_TRANSIT') conflict('ALLOCATION_NOT_ELIGIBLE', 'Linked allocation must be in transit');
        d = deliverySchema.parse({ ...d, ...(operation === 'start-transit' ? { status: 'IN_TRANSIT', transitStartedAt: now }
          : { status: 'FAILED', failedAt: now, failureReason: input.reason! }), custodyStatus: 'WITH_VOLUNTEER' });
        event = operation === 'start-transit' ? 'DELIVERY_IN_TRANSIT' : 'DELIVERY_FAILED';
      } else {
        this.assertState(before, ['PENDING', 'CLAIMED', 'PICKED_UP', 'IN_TRANSIT']);
        const t = target!, proposed = input as DeliveryReassignment;
        if (allocation.version !== proposed.allocationVersion) conflict('STALE_ALLOCATION_VERSION', 'Allocation changed; reload before rerouting');
        if (t.status !== 'ACTIVE') conflict('INACTIVE_SHELTER', 'Target shelter is inactive');
        if (requirementRevision(t) !== proposed.requirementVersion) conflict('STALE_REQUIREMENT_VERSION', 'Target requirements changed');
        if (!(['PENDING', 'CLAIMED'].includes(state) ? ['APPROVED', 'RESERVED'] : ['IN_TRANSIT']).includes(allocation.status)) conflict('ALLOCATION_NOT_ELIGIBLE', 'Allocation cannot be rerouted');
        const others = work.allocations.filter((a) => a.id !== allocation.id), otherTasks = work.deliveries.filter((r) => r.allocationId !== allocation.id);
        if (!commitmentIntegrity(t, others, otherTasks, d.resourceType)) conflict('DELIVERY_REVIEW_REQUIRED', 'Target commitments require review');
        const shortage = calculateShortages(t, others, otherTasks).find((r) => r.resourceType === d.resourceType)!;
        if (shortage.netUnmetDemand < d.quantity) conflict('INSUFFICIENT_DEMAND', 'No whole-bundle capacity at target shelter');
        if (before.volunteerId) setVolunteer(await this.assigned(store, c, actor, false));
        const { pickupRequestedBy: _p, pickupRequestedAt: _pa, completionRequestedBy: _c, completionRequestedAt: _ca, ...rest } = d;
        d = deliverySchema.parse({ ...rest, shelterId: t.id, originalShelterId: before.originalShelterId ?? before.shelterId, destinationRevision: nextVersion(before.destinationRevision ?? 1) });
        allocation = allocationSchema.parse({ ...allocation, shelterId: t.id, requirementVersion: requirementRevision(t), updatedAt: now, version: nextVersion(allocation.version) });
        entity('Shelter', t, undefined, { active: true }); shelter = t; event = 'DELIVERY_REASSIGNED';
      }
      entity('Delivery', before, d);
      if (allocation !== c.allocation) entity('Allocation', c.allocation, allocation);
      const updated = { delivery: d, allocation, shelter, centre: c.centre };
      const updatedWork = { ...work, allocations: work.allocations.map((a) => a.id === allocation.id ? allocation : a), deliveries: work.deliveries.map((r) => r.id === id ? d : r) };
      const audit = auditLogSchema.parse({ id: randomUUID(), organizationId: actor.organizationId, actorUserId: actor.userId,
        action: event, targetType: 'Delivery', targetId: id, correlationId, createdAt: now, updatedAt: now, version: 1, isDemo: d.isDemo, status: 'RECORDED' });
      return { result: { status: 200, record: this.dto(updated, updatedWork) }, change: {
        actor, entities: [...entries.values()], shelterRevisions: work.revisions, centreId: c.centre.id,
        ...(assignment ? { assignment } : {}), ...(movement ? { movement } : {}), audits: [audit],
        history: { eventId: randomUUID(), organizationId: actor.organizationId, deliveryId: id, allocationId: allocation.id,
          event, actorId: actor.userId, ...(volunteer ? { volunteerId: volunteer.id } : {}), fromStatus: state, toStatus: deliveryStatus(d),
          shelterId: d.shelterId, ...(operation === 'reassign' ? { previousShelterId: before.shelterId } : {}),
          destinationRevision: d.destinationRevision ?? 1, timestamp: now, correlationId, ...(input.reason ? { reason: input.reason } : {}) },
      } };
    });
  }
  private async page<T>(actor: AuthContext, kind: string, query: { cursor?: string | undefined },
    read: (cursor?: string) => Promise<{ items: T[]; cursor?: string }>) {
    const { cursor, ...filters } = query, scope = requestFingerprint([actor.organizationId, actor.userId, actor.role, kind, filters]);
    let underlying: string | undefined;
    if (cursor) {
      try { const decoded = cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))); if (decoded.scope !== scope) throw new Error(); underlying = decoded.cursor; }
      catch { throw new AppError(400, 'INVALID_CURSOR', 'Invalid pagination cursor'); }
    }
    try {
      const page = await read(underlying);
      return { items: page.items, nextCursor: page.cursor ? Buffer.from(JSON.stringify({ scope, cursor: page.cursor })).toString('base64url') : null };
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof OrganizationIsolationError || (error instanceof Error && error.message === 'Invalid pagination cursor')) throw new AppError(400, 'INVALID_CURSOR', 'Invalid pagination cursor');
      throw error;
    }
  }
  async get(actor: AuthContext, id: string) {
    const store = this.store(actor), c = await this.context(store, id); await this.access(store, actor, c);
    const work = await store.work([c.shelter.id]), v = actor.role === 'VOLUNTEER' ? await this.ownVolunteer(store, actor) : undefined;
    const minimal = !!v && c.delivery.volunteerId !== v.id, dto = this.dto(c, work, minimal);
    if (minimal && (!('eligible' in dto) || !dto.eligible)) throw unavailable();
    return dto;
  }
  async list(actor: AuthContext, query: DeliveryQuery, mode: 'all' | 'available' | 'review' | 'mine' = 'all') {
    this.roles(actor, ['NGO_ADMIN', 'SHELTER_MANAGER', 'VOLUNTEER']); const store = this.store(actor);
    const v = actor.role === 'VOLUNTEER' ? await this.ownVolunteer(store, actor) : undefined;
    const page = await this.page(actor, `Delivery:${mode}`, query,
      (cursor) => store.repo('Delivery').list({ limit: query.limit, ...(cursor ? { cursor } : {}) }));
    const work = await store.work([]), items = [];
    for (const row of page.items) {
      let c;
      try { c = await this.context(store, row.id); }
      catch (error) { if (error instanceof AppError && error.statusCode === 404) continue; throw error; }
      const d = c.delivery, status = deliveryStatus(d), owned = v && d.volunteerId === v.id;
      if (actor.role === 'SHELTER_MANAGER' && c.shelter.assignedManagerId !== actor.userId) continue;
      if ((query.status && status !== query.status) || (query.shelterId && d.shelterId !== query.shelterId)
        || (query.collectionCentreId && d.collectionCentreId !== query.collectionCentreId) || (query.resourceType && d.resourceType !== query.resourceType)) continue;
      const dto = this.dto(c, work, !!v && !owned), eligible = status === 'PENDING' && !d.volunteerId && !dto.reviewRequired
        && ['APPROVED', 'RESERVED'].includes(c.allocation.status) && c.shelter.status === 'ACTIVE' && c.centre.status === 'ACTIVE';
      if (v && !owned && !eligible) continue;
      if (mode === 'available' && !eligible) continue;
      if (mode === 'review' && (!dto.reviewRequired || (v && !owned))) continue;
      if (mode === 'mine' && (!owned || terminalDelivery(d))) continue;
      items.push(dto);
    }
    return { items, nextCursor: page.nextCursor };
  }
  async history(actor: AuthContext, id: string | undefined, query: VolunteerQuery) {
    this.roles(actor, id ? ['NGO_ADMIN', 'VOLUNTEER', 'SHELTER_MANAGER'] : ['VOLUNTEER']); const store = this.store(actor);
    if (id) await this.access(store, actor, await this.context(store, id), false);
    const volunteer = !id ? await this.ownVolunteer(store, actor) : undefined;
    const page = await this.page(actor, `History:${id ?? 'me'}`, query, (cursor) => store.history(query.limit, cursor));
    return { ...page, items: page.items.filter((h) => id ? h.deliveryId === id : h.volunteerId === volunteer!.id) };
  }
  async alternatives(actor: AuthContext, id: string, query: VolunteerQuery) {
    const store = this.store(actor), c = await this.context(store, id); await this.access(store, actor, c, false);
    this.assertState(c.delivery, ['PENDING', 'CLAIMED', 'PICKED_UP', 'IN_TRANSIT']);
    const page = await this.page(actor, `Alternatives:${id}`, query, (cursor) => store.repo('Shelter').list({ limit: query.limit, ...(cursor ? { cursor } : {}) }));
    const work = await store.work([]), others = work.allocations.filter((a) => a.id !== c.allocation.id), tasks = work.deliveries.filter((d) => d.allocationId !== c.allocation.id), items = [];
    for (const row of page.items) {
      const s = await store.repo('Shelter').get(row.id);
      if (!s || s.id === c.shelter.id || s.status !== 'ACTIVE' || (actor.role === 'SHELTER_MANAGER' && s.assignedManagerId !== actor.userId)) continue;
      if (!commitmentIntegrity(s, others, tasks, c.delivery.resourceType)) continue;
      const shortage = calculateShortages(s, others, tasks).find((r) => r.resourceType === c.delivery.resourceType)!;
      if (shortage.netUnmetDemand < c.delivery.quantity) continue;
      items.push({ id: s.id, name: s.name, area: s.area, resourceType: c.delivery.resourceType, canAcceptWholeBundle: true,
        requirementVersion: requirementRevision(s), ...(actor.role === 'NGO_ADMIN' ? { netUnmetDemand: shortage.netUnmetDemand } : {}) });
    }
    return { items, nextCursor: page.nextCursor, wholeBundleOnly: true, requiresNgoApproval: true };
  }
  async volunteer(actor: AuthContext, id?: string) {
    this.roles(actor, ['NGO_ADMIN', 'VOLUNTEER']); const store = this.store(actor);
    const v = id ? await store.repo('Volunteer').get(id) : await this.ownVolunteer(store, actor);
    if (!v || (actor.role === 'VOLUNTEER' && v.userId !== actor.userId)) throw unavailable();
    return this.volunteerDto(v, await store.repo('Delivery').all());
  }
  async volunteers(actor: AuthContext, query: VolunteerQuery) {
    this.roles(actor, ['NGO_ADMIN']); const store = this.store(actor);
    const page = await this.page(actor, 'Volunteers', query, (cursor) => store.repo('Volunteer').list({ limit: query.limit, ...(cursor ? { cursor } : {}) }));
    const deliveries = await store.repo('Delivery').all();
    return { ...page, items: page.items.map((v) => this.volunteerDto(v, deliveries)).filter((v) => !query.availability || v.availability === query.availability) };
  }
  async availability(actor: AuthContext, input: { version: number; availability: 'AVAILABLE' | 'OFFLINE' }, key: string | undefined, correlationId: string) {
    this.roles(actor, ['VOLUNTEER']); const store = this.store(actor);
    return this.execute(store, actor, 'volunteers:availability', key, input, async () => {
      const v = await this.ownVolunteer(store, actor);
      if (v.version !== input.version) conflict('STALE_VERSION', 'Volunteer version changed');
      if (v.status === 'INACTIVE') throw forbidden();
      const deliveries = await store.repo('Delivery').all(), dto = this.volunteerDto(v, deliveries), guard = await store.assignment(v.userId);
      const active = dto.activeDeliveryId;
      if ((guard && guard !== active) || (!!active !== (v.status === 'BUSY'))) conflict('VOLUNTEER_ASSIGNMENT_CONFLICT', 'Availability and assignment require review');
      const now = new Date().toISOString(), after = volunteerSchema.parse({ ...v, status: active ? 'BUSY' : input.availability,
        availabilityAfterDelivery: input.availability, version: nextVersion(v.version), updatedAt: now });
      const audit = auditLogSchema.parse({ id: randomUUID(), organizationId: actor.organizationId, actorUserId: actor.userId,
        action: 'VOLUNTEER_AVAILABILITY_UPDATED', targetType: 'Volunteer', targetId: v.id, correlationId,
        createdAt: now, updatedAt: now, version: 1, isDemo: v.isDemo, status: 'RECORDED' });
      return { result: { status: 200, record: this.volunteerDto(after, deliveries) }, change: {
        actor, entities: [{ type: 'Volunteer', before: v, after }], shelterRevisions: {}, audits: [audit],
        assignment: { userId: v.userId, volunteerId: v.id, deliveryId: active ?? v.id, mode: active ? 'hold' : 'empty' },
      } };
    });
  }
}
