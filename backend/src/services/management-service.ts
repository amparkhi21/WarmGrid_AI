import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AuthContext } from '../auth/types';
import { normalizeRole } from '../auth/roles';
import { createDynamoDBDocumentClient } from '../config/dynamodb';
import type { Environment } from '../config/env';
import { auditLogSchema, collectionCentreSchema, shelterSchema, type CollectionCentre, type Shelter, type User } from '../models/entities';
import { ManagementRepository, type ManagementStore } from '../repositories/management-repository';
import { isActiveWork, type FacilityType } from '../repositories/work-fences';
import { OrganizationIsolationError } from '../repositories/entity-repository';
import { toFrontendShelter } from '../integrations/frontend-dto';
import { AppError } from '../utils/app-error';
import { calculateShortages, inventorySummary, shelterRequirements } from './management-calculations';
import type { CreateCentreInput, CreateShelterInput, ManagementQuery, PatchCentreInput, PatchRequirementsInput, PatchShelterInput } from '../validators/management';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const unavailable = () => new AppError(404, 'RESOURCE_UNAVAILABLE', 'Resource unavailable');
const forbidden = () => new AppError(403, 'FORBIDDEN', 'Access denied');
const badInput = () => new AppError(400, 'INVALID_REQUEST', 'Invalid management request');
const cursorSchema = z.object({ scope: z.string(), cursor: z.string().min(1).max(4096) }).strict();

export class ManagementService {
  private factory: ((org: string) => ManagementStore) | undefined;
  constructor(private readonly config: Environment, storeFor?: (org: string) => ManagementStore) { this.factory = storeFor; }
  private store(org: string) {
    if (!this.factory) {
      const client = createDynamoDBDocumentClient(this.config);
      this.factory = (organizationId) => new ManagementRepository(client, this.config.DYNAMODB_TABLE_NAME, organizationId);
    }
    return this.factory(org);
  }
  private role(actor: AuthContext, centre = false) {
    if (actor.role !== 'NGO_ADMIN' && (centre || actor.role !== 'SHELTER_MANAGER')) throw forbidden();
  }
  private async shelter(actor: AuthContext, id: string, store: ManagementStore) {
    this.role(actor);
    const shelter = await store.repo('Shelter').get(id);
    if (!shelter || (actor.role === 'SHELTER_MANAGER' && shelter.assignedManagerId !== actor.userId)) throw unavailable();
    return shelter;
  }
  private async centre(actor: AuthContext, id: string, store: ManagementStore) {
    this.role(actor, true); const centre = await store.repo('CollectionCentre').get(id);
    if (!centre) throw unavailable(); return centre;
  }
  private checkVersion(current: { version: number }, version: number) {
    if (current.version !== version) throw new AppError(409, 'STALE_VERSION', 'Record version is stale; reload and retry');
  }
  private async manager(store: ManagementStore, id: string | null | undefined): Promise<User | undefined> {
    if (!id) return undefined;
    const user = await store.repo('User').get(id);
    if (!user || user.status !== 'ACTIVE' || normalizeRole(user.role) !== 'SHELTER_MANAGER') {
      throw new AppError(400, 'INVALID_MANAGER', 'Select an active shelter manager in your organization');
    }
    return user;
  }
  private async deactivationFence(store: ManagementStore, type: FacilityType, id: string) {
    const revision = await store.fence(type, id);
    const [allocations, deliveries] = await Promise.all([store.repo('Allocation').all(), store.repo('Delivery').all()]);
    const matches = (r: { shelterId: string; collectionCentreId: string }) => (type === 'Shelter' ? r.shelterId : r.collectionCentreId) === id;
    if (allocations.some((r) => matches(r) && isActiveWork(r)) || deliveries.some((r) => matches(r) && isActiveWork(r))) {
      throw new AppError(409, 'ACTIVE_WORK_EXISTS', 'Resolve active allocations and deliveries before deactivation');
    }
    return revision;
  }
  private audits(actor: AuthContext, type: FacilityType, entity: Shelter | CollectionCentre, actions: string[]) {
    return actions.map((action) => auditLogSchema.parse({ id: randomUUID(), organizationId: actor.organizationId,
      createdAt: entity.updatedAt, updatedAt: entity.updatedAt, version: 1, isDemo: entity.isDemo, status: 'RECORDED',
      actorUserId: actor.userId, action, targetType: type, targetId: entity.id }));
  }
  private async work(store: ManagementStore) {
    const [allocations, deliveries] = await Promise.all([store.repo('Allocation').all(), store.repo('Delivery').all()]);
    return { allocations, deliveries };
  }
  private shelterDto(shelter: Shelter, work: Awaited<ReturnType<ManagementService['work']>>) {
    const currentOccupancy = shelter.currentOccupancy ?? shelter.people;
    return { ...toFrontendShelter(shelter), organizationId: shelter.organizationId, address: shelter.address ?? null,
      city: shelter.city ?? null, state: shelter.state ?? null, maxCapacity: shelter.maxCapacity ?? null, currentOccupancy,
      vulnerablePopulation: shelter.vulnerablePopulation ?? null,
      overCapacity: shelter.maxCapacity === undefined ? null : currentOccupancy > shelter.maxCapacity,
      requirements: calculateShortages(shelter, work.allocations, work.deliveries), assignedManagerId: shelter.assignedManagerId ?? null,
      // Explicit records let clients distinguish unknown categories from the
      // legacy six-row calculation view without breaking its numeric shape.
      recordedRequirements: shelterRequirements(shelter).filter(r => r.resourceType === 'BLANKET'
        || shelter.requirements?.some(known => known.resourceType === r.resourceType)),
      missingResourceTypes: shelterRequirements(shelter).filter(r => r.resourceType !== 'BLANKET'
        && !shelter.requirements?.some(known => known.resourceType === r.resourceType)).map(r => r.resourceType),
      requirementVersion: shelter.requirementVersion ?? shelter.version,
      status: shelter.status, version: shelter.version, createdAt: shelter.createdAt, updatedAt: shelter.updatedAt, isDemo: shelter.isDemo };
  }
  private async page(actor: AuthContext, type: FacilityType, query: ManagementQuery, store: ManagementStore) {
    const { cursor, ...filters } = query;
    const scope = hash([actor.organizationId, actor.userId, actor.role, type, filters]);
    let underlying: string | undefined;
    if (cursor) {
      try {
        const decoded = cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
        if (decoded.scope !== scope) throw new Error('Scope mismatch');
        underlying = decoded.cursor;
      } catch { throw new AppError(400, 'INVALID_CURSOR', 'Invalid pagination cursor'); }
    }
    const source = store.repo(type);
    let page;
    try {
      page = await source.list({ limit: query.limit, ...(underlying ? { cursor: underlying } : {}),
        ...(query.status ? { status: query.status } : type === 'Shelter' && query.risk ? { relatedId: query.risk } : {}) });
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof OrganizationIsolationError
        || (error instanceof Error && error.message === 'Invalid pagination cursor')) throw new AppError(400, 'INVALID_CURSOR', 'Invalid pagination cursor');
      throw error;
    }
    // GSI rows can be stale: re-read exact records before authorizing/filtering.
    const canonical = await Promise.all(page.items.map((item) => source.get(item.id)));
    const lower = (value: string) => value.toLocaleLowerCase('en-US');
    const items = canonical.filter((item): item is Shelter | CollectionCentre => Boolean(item)).filter((item) =>
      (!query.search || lower(item.name).includes(lower(query.search))) && (!query.city || lower(item.city ?? '') === lower(query.city))
      && (!query.state || lower(item.state ?? '') === lower(query.state)) && (!query.status || item.status === query.status)
      && (!query.risk || ('risk' in item && item.risk === query.risk))
      && (type !== 'Shelter' || actor.role !== 'SHELTER_MANAGER' || ('assignedManagerId' in item && item.assignedManagerId === actor.userId)));
    return { items, nextCursor: page.cursor ? Buffer.from(JSON.stringify({ scope, cursor: page.cursor })).toString('base64url') : null };
  }
  async listShelters(actor: AuthContext, query: ManagementQuery) {
    this.role(actor); const store = this.store(actor.organizationId), page = await this.page(actor, 'Shelter', query, store);
    const work = await this.work(store);
    return { items: page.items.map((r) => this.shelterDto(r as Shelter, work)), nextCursor: page.nextCursor };
  }
  async getShelter(actor: AuthContext, id: string) {
    const store = this.store(actor.organizationId), shelter = await this.shelter(actor, id, store);
    return this.shelterDto(shelter, await this.work(store));
  }
  async shortages(actor: AuthContext, id: string) {
    const dto = await this.getShelter(actor, id);
    return { shelterId: dto.id, version: dto.version, requirementVersion: dto.requirementVersion, resources: dto.requirements };
  }
  async createShelter(actor: AuthContext, input: CreateShelterInput) {
    if (actor.role !== 'NGO_ADMIN') throw forbidden();
    const store = this.store(actor.organizationId), organization = await store.repo('Organization').get(actor.organizationId);
    if (!organization || organization.status !== 'ACTIVE') throw forbidden();
    const now = new Date().toISOString(), id = input.id ?? `SH-${randomUUID()}`;
    const resourceShell = { needed: 0, received: 0, requirements: input.requirements } as Shelter;
    const requirements = input.requirements, blanket = shelterRequirements(resourceShell)[0]!;
    const { id: _id, ...details } = input;
    const normalized = { ...details, area: input.area ?? input.city, assignedManagerId: input.assignedManagerId ?? null, requirements };
    const entity = shelterSchema.parse({ ...normalized, id, organizationId: actor.organizationId, version: 1, requirementVersion: 1, isDemo: organization.isDemo,
      createdAt: now, updatedAt: now, people: input.currentOccupancy, needed: blanket.requiredQuantity, received: blanket.availableQuantity,
      creationRequestHash: hash([actor.userId, normalized]) });
    const existing = await store.repo('Shelter').get(id);
    if (existing) return this.replayShelter(actor, entity, existing, store);
    const manager = await this.manager(store, entity.assignedManagerId);
    const fenceRevision = entity.status === 'INACTIVE' ? await this.deactivationFence(store, 'Shelter', id) : undefined;
    const actions = ['SHELTER_CREATED', ...(manager ? ['SHELTER_MANAGER_ASSIGNED'] : [])];
    try { await store.commit({ type: 'Shelter', entity, actor, audits: this.audits(actor, 'Shelter', entity, actions),
      ...(manager ? { manager } : {}), ...(fenceRevision === undefined ? {} : { fenceRevision }) }); }
    catch (error) {
      if (error instanceof AppError && error.statusCode === 409) {
        const winner = await store.repo('Shelter').get(id);
        if (winner) return this.replayShelter(actor, entity, winner, store);
      }
      throw error;
    }
    return { created: true, record: this.shelterDto(entity, await this.work(store)) };
  }
  private async replayShelter(actor: AuthContext, desired: Shelter, existing: Shelter, store: ManagementStore) {
    if (!desired.creationRequestHash || existing.creationRequestHash !== desired.creationRequestHash) throw new AppError(409, 'RESOURCE_EXISTS', 'A record with this identifier already exists');
    return { created: false, record: this.shelterDto(existing, await this.work(store)) };
  }
  async patchShelter(actor: AuthContext, id: string, input: PatchShelterInput) {
    const store = this.store(actor.organizationId), current = await this.shelter(actor, id, store);
    this.checkVersion(current, input.version);
    if (actor.role === 'SHELTER_MANAGER' && ['assignedManagerId', 'status', 'maxCapacity', 'risk'].some((key) => key in input)) throw forbidden();
    if (actor.role === 'SHELTER_MANAGER' && current.status === 'INACTIVE') throw new AppError(409, 'INACTIVE_SHELTER', 'Shelter is inactive');
    const { version, ...changes } = input;
    const parsed = shelterSchema.safeParse({ ...current, ...changes,
      requirementVersion: current.requirementVersion ?? current.version,
      ...(input.currentOccupancy === undefined ? {} : { people: input.currentOccupancy }),
      updatedAt: new Date().toISOString(), version: version + 1 });
    if (!parsed.success) throw badInput();
    const entity = parsed.data, manager = await this.manager(store, entity.assignedManagerId);
    const actions = ['SHELTER_UPDATED'];
    if (entity.assignedManagerId !== current.assignedManagerId) actions.push('SHELTER_MANAGER_ASSIGNED');
    const fenceRevision = input.status === 'INACTIVE' ? await this.deactivationFence(store, 'Shelter', id) : undefined;
    if (input.status === 'INACTIVE' && current.status !== 'INACTIVE') actions.push('SHELTER_DEACTIVATED');
    await store.commit({ type: 'Shelter', entity, actor, expectedVersion: version, audits: this.audits(actor, 'Shelter', entity, actions),
      ...(manager ? { manager } : {}), ...(fenceRevision === undefined ? {} : { fenceRevision }) });
    return this.shelterDto(entity, await this.work(store));
  }
  async patchRequirements(actor: AuthContext, id: string, input: PatchRequirementsInput) {
    const store = this.store(actor.organizationId), current = await this.shelter(actor, id, store);
    this.checkVersion(current, input.version);
    if (actor.role === 'SHELTER_MANAGER' && current.status === 'INACTIVE') throw new AppError(409, 'INACTIVE_SHELTER', 'Shelter is inactive');
    const known = shelterRequirements(current).filter(r => r.resourceType === 'BLANKET'
      || current.requirements?.some(known => known.resourceType === r.resourceType));
    for (const change of input.requirements) {
      const index = known.findIndex(r => r.resourceType === change.resourceType);
      if (index >= 0) known[index] = { resourceType: change.resourceType,
        requiredQuantity: change.requiredQuantity ?? known[index]!.requiredQuantity,
        availableQuantity: change.availableQuantity ?? known[index]!.availableQuantity };
      else {
        if (change.requiredQuantity === undefined || change.availableQuantity === undefined) throw badInput();
        known.push({ resourceType: change.resourceType, requiredQuantity: change.requiredQuantity, availableQuantity: change.availableQuantity });
      }
    }
    const requirements = known;
    const blankets = requirements[0]!;
    const entity = shelterSchema.parse({ ...current, requirements, needed: blankets.requiredQuantity, received: blankets.availableQuantity,
      requirementVersion: (current.requirementVersion ?? current.version) + 1,
      version: input.version + 1, updatedAt: new Date().toISOString() });
    await store.commit({ type: 'Shelter', entity, actor, expectedVersion: input.version,
      audits: this.audits(actor, 'Shelter', entity, ['SHELTER_REQUIREMENTS_UPDATED']) });
    return this.shelterDto(entity, await this.work(store));
  }
  private centreDto(centre: CollectionCentre, inventory: Parameters<typeof inventorySummary>[2]) {
    return { id: centre.id, organizationId: centre.organizationId, name: centre.name, area: centre.area, address: centre.address ?? null,
      city: centre.city ?? null, state: centre.state ?? null, lat: centre.lat, lng: centre.lng, status: centre.status,
      version: centre.version, createdAt: centre.createdAt, updatedAt: centre.updatedAt, isDemo: centre.isDemo,
      inventorySummary: inventorySummary(centre.organizationId, centre.id, inventory).totals };
  }
  async listCentres(actor: AuthContext, query: ManagementQuery) {
    this.role(actor, true); if (query.risk) throw badInput();
    const store = this.store(actor.organizationId), page = await this.page(actor, 'CollectionCentre', query, store);
    const inventory = await store.repo('Inventory').all();
    return { items: page.items.map((r) => this.centreDto(r as CollectionCentre, inventory)), nextCursor: page.nextCursor };
  }
  async getCentre(actor: AuthContext, id: string) {
    const store = this.store(actor.organizationId), centre = await this.centre(actor, id, store);
    return this.centreDto(centre, await store.repo('Inventory').all());
  }
  async centreInventory(actor: AuthContext, id: string) {
    const store = this.store(actor.organizationId); await this.centre(actor, id, store);
    return inventorySummary(actor.organizationId, id, await store.repo('Inventory').all());
  }
  async createCentre(actor: AuthContext, input: CreateCentreInput) {
    this.role(actor, true); const store = this.store(actor.organizationId);
    const organization = await store.repo('Organization').get(actor.organizationId);
    if (!organization || organization.status !== 'ACTIVE') throw forbidden();
    const { id: suppliedId, ...details } = input, normalized = { ...details, area: input.area ?? input.city };
    const now = new Date().toISOString();
    const entity = collectionCentreSchema.parse({ ...normalized, id: suppliedId ?? `CC-${randomUUID()}`, organizationId: actor.organizationId,
      version: 1, createdAt: now, updatedAt: now, isDemo: organization.isDemo, creationRequestHash: hash([actor.userId, normalized]) });
    const replay = async (existing: CollectionCentre) => {
      if (existing.creationRequestHash !== entity.creationRequestHash) throw new AppError(409, 'RESOURCE_EXISTS', 'A record with this identifier already exists');
      return { created: false, record: this.centreDto(existing, await store.repo('Inventory').all()) };
    };
    const existing = await store.repo('CollectionCentre').get(entity.id); if (existing) return replay(existing);
    const fenceRevision = entity.status === 'INACTIVE' ? await this.deactivationFence(store, 'CollectionCentre', entity.id) : undefined;
    try { await store.commit({ type: 'CollectionCentre', entity, actor, audits: this.audits(actor, 'CollectionCentre', entity, ['COLLECTION_CENTRE_CREATED']),
      ...(fenceRevision === undefined ? {} : { fenceRevision }) }); }
    catch (error) {
      if (error instanceof AppError && error.statusCode === 409) { const winner = await store.repo('CollectionCentre').get(entity.id); if (winner) return replay(winner); }
      throw error;
    }
    return { created: true, record: this.centreDto(entity, await store.repo('Inventory').all()) };
  }
  async patchCentre(actor: AuthContext, id: string, input: PatchCentreInput) {
    const store = this.store(actor.organizationId), current = await this.centre(actor, id, store);
    this.checkVersion(current, input.version);
    const { version, ...changes } = input;
    const entity = collectionCentreSchema.parse({ ...current, ...changes, version: version + 1, updatedAt: new Date().toISOString() });
    const fenceRevision = input.status === 'INACTIVE' ? await this.deactivationFence(store, 'CollectionCentre', id) : undefined;
    const actions = ['COLLECTION_CENTRE_UPDATED', ...(input.status === 'INACTIVE' && current.status !== 'INACTIVE' ? ['COLLECTION_CENTRE_DEACTIVATED'] : [])];
    await store.commit({ type: 'CollectionCentre', entity, actor, expectedVersion: version, audits: this.audits(actor, 'CollectionCentre', entity, actions),
      ...(fenceRevision === undefined ? {} : { fenceRevision }) });
    return this.centreDto(entity, await store.repo('Inventory').all());
  }
}
