import type { AuthContext } from '../auth/types';
import { createDynamoDBDocumentClient } from '../config/dynamodb';
import type { Environment } from '../config/env';
import type { Allocation, CollectionCentre, Delivery, Entities, EntityType, Inventory, Shelter } from '../models/entities';
import { EntityRepository } from '../repositories/entity-repository';
import type { ReadRepository } from '../repositories/management-repository';
import type { BatchAllocationRequest, DemandIncoming, ReallocationSnapshot, Shelter as AIShelter } from '../integrations/ai/contracts';
import { AppError } from '../utils/app-error';
import { isCommitted, linkedDeliveries, matchingDelivery, commitmentIntegrity } from './allocation-calculations';
import { calculateShortages, recordedRequirements } from './management-calculations';
import { requestFingerprint } from './donation-service';
import { z } from 'zod';

export interface AISnapshotStore { repo<K extends EntityType>(type: K): ReadRepository<K> }
export interface SnapshotRecords { shelters: Shelter[]; centres: CollectionCentre[]; inventory: Inventory[]; allocations: Allocation[]; deliveries: Delivery[] }
export const sourceVersions = (rows: { id: string; version: number }[]) => rows.map(r => [r.id, r.version] as const).sort(([a], [b]) => a.localeCompare(b));
export const workFingerprint = (allocations: Allocation[], deliveries: Delivery[], shelterId: string) => requestFingerprint([
  sourceVersions(allocations.filter(a => a.shelterId === shelterId)), sourceVersions(deliveries.filter(d => d.shelterId === shelterId)),
]);
export interface TrustedSnapshot {
  records: SnapshotRecords; shelters: AIShelter[]; incoming: DemandIncoming[];
  metadata: { generatedAt: string; readStartedAt: string; fingerprint: string; consistency: 'REVALIDATED_MULTI_READ'; transactional: false;
    completeness: 'COMPLETE_WITHIN_SCOPE'; dataCompleteness: 'COMPLETE' | 'PARTIAL'; sourceVersions: Record<string, readonly (readonly [string, number])[]>; warnings: string[] };
}
const unavailable = () => new AppError(404, 'RESOURCE_UNAVAILABLE', 'Resource unavailable');
export class AISnapshotBuilder {
  private factory: ((org: string) => AISnapshotStore) | undefined;
  constructor(private readonly config: Environment, factory?: (org: string) => AISnapshotStore) { this.factory = factory; }
  private store(org: string) {
    if (!this.factory) { const client = createDynamoDBDocumentClient(this.config);
      this.factory = organizationId => ({ repo: <K extends EntityType>(type: K) => new EntityRepository(client, this.config.DYNAMODB_TABLE_NAME, organizationId, type) }); }
    return this.factory(org);
  }
  async build(actor: AuthContext, shelterIds?: string[], organizationWide = false): Promise<TrustedSnapshot> {
    if (!['NGO_ADMIN', 'SHELTER_MANAGER'].includes(actor.role) || (organizationWide && actor.role !== 'NGO_ADMIN')) throw new AppError(403, 'FORBIDDEN', 'Access denied');
    const store = this.store(actor.organizationId), readStartedAt = new Date().toISOString();
    const all = async <K extends EntityType>(type: K, maximum = 10000): Promise<Entities[K][]> => {
      const rows: Entities[K][] = []; let cursor: string | undefined; let pages = 0;
      do { const page = await store.repo(type).list({ limit: 100, ...(cursor ? { cursor } : {}) }); rows.push(...page.items); cursor = page.cursor;
        if (rows.length > maximum || ++pages > 200) throw new AppError(422, 'AI_SNAPSHOT_TOO_LARGE', 'Organization exceeds AI snapshot limits');
      } while (cursor); return rows;
    };
    const read = async (): Promise<SnapshotRecords> => {
      const selected = shelterIds ? await Promise.all(shelterIds.map(id => store.repo('Shelter').get(id))) : await all('Shelter');
      if (selected.some(s => !s || (shelterIds && actor.role === 'SHELTER_MANAGER' && s.assignedManagerId !== actor.userId))) throw unavailable();
      const shelters = (selected as Shelter[]).filter(s => actor.role === 'NGO_ADMIN' || s.assignedManagerId === actor.userId);
      if (!shelters.length) throw new AppError(422, 'AI_INSUFFICIENT_DATA', 'No authorized shelters are available');
      if (shelters.length > 25) throw new AppError(422, 'AI_SNAPSHOT_TOO_LARGE', 'Select at most 25 shelters');
      const ids = new Set(shelters.map(s => s.id));
      const [allAllocations, allDeliveries, centres, inventory] = await Promise.all([
        all('Allocation'), all('Delivery'),
        organizationWide ? all('CollectionCentre', 50) : Promise.resolve([] as CollectionCentre[]),
        organizationWide ? all('Inventory', 300) : Promise.resolve([] as Inventory[]),
      ]);
      const allocations = allAllocations.filter(a => ids.has(a.shelterId));
      // Retain conflicting links so selecting one shelter cannot hide corruption.
      const deliveries = allDeliveries.filter(d => ids.has(d.shelterId)
        || allocations.some(a => a.id === d.allocationId || a.deliveryId === d.id));
      if (centres.length > 50 || inventory.length > 300 || allocations.length > 10000 || deliveries.length > 10000) throw new AppError(422, 'AI_SNAPSHOT_TOO_LARGE', 'Organization exceeds AI snapshot limits');
      const records = { shelters, centres, inventory, allocations, deliveries };
      if (Object.values(records).flat().some(r => r.organizationId !== actor.organizationId || r.deletedAt)) throw unavailable();
      return records;
    };
    const versions = (records: SnapshotRecords) => Object.fromEntries(Object.entries(records).map(([key, rows]) => [key, sourceVersions(rows)]));
    for (let attempt = 0; attempt < 3; attempt++) {
      let records: SnapshotRecords, second: SnapshotRecords;
      try { records = await read(); second = await read(); }
      catch (error) { if (error instanceof z.ZodError) throw new AppError(422, 'AI_INSUFFICIENT_DATA', 'Required shelter, location or inventory data is missing or invalid'); throw error; }
      const first = versions(records);
      if (requestFingerprint(first) !== requestFingerprint(versions(second))) continue;
      const warnings = ['Reads are individually consistent, not an atomic database snapshot.', 'Quantities preserve recorded counts; storage does not specify physical units. Donation pledges are not stock.'];
      const incoming: DemandIncoming[] = [];
      for (const a of records.allocations.filter(isCommitted)) {
        const linked = linkedDeliveries(a, records.deliveries);
        if (incoming.some(i => i.allocationId === a.id) || (a.deliveryId && !linked.some(d => d.id === a.deliveryId))
          || linked.length > 1 || linked.some(d => !matchingDelivery(a, d)
            || ['DELIVERED', 'RETURNED'].includes(d.custodyStatus ?? '') || ['DELIVERED', 'Delivered', 'CANCELLED', 'RETURNED'].includes(d.status))) {
          throw new AppError(409, 'AI_COMMITMENT_INCONSISTENT', 'Existing commitments require review');
        }
        const d = linked[0];
        incoming.push({ allocationId: a.id, organizationId: a.organizationId, shelterId: a.shelterId, collectionCentreId: a.collectionCentreId,
          resourceType: a.resourceType, quantity: a.quantity, status: a.status as DemandIncoming['status'],
          ...(d ? { deliveryId: d.id, deliveryStatus: d.status, ...(d.destinationRevision ? { destinationRevision: d.destinationRevision } : {}) } : {}),
          ...(d?.expectedArrivalAt ? { expectedArrivalAt: d.expectedArrivalAt } : {}),
          alreadyIncludedInAvailable: false });
        if (d?.status === 'FAILED') warnings.push(`Failed delivery commitment ${d.id} still has custody and requires review.`);
        if (!d?.expectedArrivalAt) warnings.push(`Incoming allocation ${a.id} has no recorded arrival time; projected eligibility is conservative.`);
      }
      const shelters = records.shelters.map(s => {
        const shortages = calculateShortages(s, records.allocations, records.deliveries);
        if (shortages.some(r => !commitmentIntegrity(s, records.allocations, records.deliveries, r.resourceType))) throw new AppError(409, 'AI_COMMITMENT_INCONSISTENT', 'Existing commitments require review');
        if (s.maxCapacity === undefined || s.vulnerablePopulation === undefined) warnings.push(`Shelter ${s.id} has incomplete capacity or vulnerability information.`);
        const known = recordedRequirements(s);
        const missing = ['JACKET', 'SWEATER', 'GLOVES', 'SOCKS', 'OTHER'].filter(type => !known.some(r => r.resourceType === type));
        if (missing.length) warnings.push(`Shelter ${s.id} has missing resource requirements: ${missing.join(', ')}.`);
        // Only explicit requirements are sent; zero for a missing category would fabricate data.
        const requirements = s.requirements && known.map(r => ({ ...r, ...shortages.find(q => q.resourceType === r.resourceType)! }))
          .map(({ resourceType, requiredQuantity, availableQuantity, confirmedIncomingQuantity, physicalShortage, netUnmetDemand }) =>
            ({ resourceType, requiredQuantity, availableQuantity, confirmedIncomingQuantity, physicalShortage, netUnmetDemand }));
        return { id: s.id, organizationId: s.organizationId, name: s.name, area: s.area, people: s.people, needed: s.needed,
          received: s.received, temp: s.temp, risk: s.risk, lat: s.lat, lng: s.lng, status: s.status, version: s.version,
          createdAt: s.createdAt, updatedAt: s.updatedAt, isDemo: s.isDemo, requirementVersion: s.requirementVersion ?? s.version,
          ...(s.maxCapacity === undefined ? {} : { maxCapacity: s.maxCapacity }),
          ...(s.vulnerablePopulation === undefined ? {} : { vulnerablePopulation: s.vulnerablePopulation }),
          ...(s.currentOccupancy === undefined ? {} : { currentOccupancy: s.currentOccupancy }), ...(requirements ? { requirements } : {}) };
      });
      const fingerprint = requestFingerprint([actor.organizationId, actor.userId, actor.role, first]);
      const complete = records.shelters.every(s => s.maxCapacity !== undefined && s.vulnerablePopulation !== undefined && recordedRequirements(s).length === 6)
        && incoming.every(i => i.expectedArrivalAt !== undefined);
      return { records, shelters, incoming, metadata: { generatedAt: new Date().toISOString(), readStartedAt, fingerprint,
        consistency: 'REVALIDATED_MULTI_READ', transactional: false, completeness: 'COMPLETE_WITHIN_SCOPE', dataCompleteness: complete ? 'COMPLETE' : 'PARTIAL', sourceVersions: first, warnings } };
    }
    throw new AppError(409, 'AI_SNAPSHOT_CHANGED', 'Records changed during analysis; retry');
  }
}
export function allocationInput(snapshot: TrustedSnapshot, organizationId: string, options: Pick<BatchAllocationRequest, 'demandMode' | 'forecastHours' | 'resourceTypes'>): BatchAllocationRequest {
  if (!snapshot.records.centres.length) throw new AppError(422, 'AI_INSUFFICIENT_DATA', 'No collection centres are available');
  return { organizationId, snapshotGeneratedAt: snapshot.metadata.generatedAt, shelters: snapshot.shelters,
    collectionCentres: snapshot.records.centres.map(({ id, organizationId, name, area, lat, lng, status, version, isDemo }) => ({ id, organizationId, name, area, lat, lng, status, version, isDemo })),
    inventory: snapshot.records.inventory.map(({ createdAt: _created, updatedAt: _updated, ...r }) => r),
    confirmedIncoming: snapshot.incoming, ...options };
}
export function reallocationInput(snapshot: TrustedSnapshot, organizationId: string, forecastHours: 24 | 48): ReallocationSnapshot {
  const base = allocationInput(snapshot, organizationId, { forecastHours });
  return { organizationId, snapshotGeneratedAt: base.snapshotGeneratedAt, shelters: base.shelters, collectionCentres: base.collectionCentres,
    inventory: base.inventory, allocations: snapshot.records.allocations.map(({ id, organizationId, collectionCentreId, shelterId, inventoryId, resourceType, quantity, status, version, requirementVersion, inventoryVersion, deliveryId }) =>
      ({ id, organizationId, collectionCentreId, shelterId, inventoryId, resourceType, quantity, status, version, requirementVersion, inventoryVersion, deliveryId })),
    deliveries: snapshot.records.deliveries.map(d => {
      const a = snapshot.records.allocations.find(a => a.id === d.allocationId), centre = snapshot.records.centres.find(c => c.id === d.collectionCentreId), shelter = snapshot.records.shelters.find(s => s.id === d.shelterId);
      return { deliveryId: d.id, allocationId: d.allocationId, organizationId, centreId: d.collectionCentreId, shelterId: d.shelterId,
        resourceType: d.resourceType, quantity: d.quantity, status: d.status, version: d.version, allocationVersion: a?.version,
        destinationRevision: d.destinationRevision, requirementVersion: a?.requirementVersion, custodyStatus: d.custodyStatus,
        hasAssignedVolunteer: Boolean(d.volunteerId), isDemo: d.isDemo,
        ...(centre ? { pickupLocation: { id: centre.id, lat: centre.lat, lng: centre.lng } } : {}),
        ...(shelter ? { currentDestination: { id: shelter.id, lat: shelter.lat, lng: shelter.lng } } : {}) };
    }), commitmentSnapshotComplete: true, confirmedIncoming: snapshot.incoming, forecastHours, weatherMode: 'FETCH_ONCE' };
}
