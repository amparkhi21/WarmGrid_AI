import { z } from 'zod';
import type { AuthContext } from '../auth/types';
import type { Environment } from '../config/env';
import { createDynamoDBDocumentClient } from '../config/dynamodb';
import { type Entities, type EntityType } from '../models/entities';
import type { DeliveryHistory } from '../models/delivery-history';
import type { InventoryMovement } from '../models/inventory-movement';
import { DashboardRepository, type DashboardStore } from '../repositories/dashboard-repository';
import type { ReadRepository } from '../repositories/management-repository';
import { AppError } from '../utils/app-error';
import { requestFingerprint } from './donation-service';
import type { AnalyticsQuery } from '../validators/dashboard';

export type DashboardRecords = { [K in EntityType]: Entities[K][] };
export interface DashboardData { records: DashboardRecords; history: DeliveryHistory[]; movements: InventoryMovement[]; assignment: string | undefined; readStartedAt: string; readCompletedAt: string; queryCount: number; fingerprint: string; warnings: string[] }
export class DashboardDataLoader {
  private client: ReturnType<typeof createDynamoDBDocumentClient> | undefined;
  constructor(private readonly config: Environment, private readonly factory?: (org: string, signal?: AbortSignal) => DashboardStore) {}
  async load(actor: AuthContext, history: boolean, signal?: AbortSignal): Promise<DashboardData> {
    if (!['NGO_ADMIN', 'SHELTER_MANAGER', 'VOLUNTEER', 'DONOR'].includes(actor.role)) throw new AppError(403, 'FORBIDDEN', 'Access denied');
    const cancel = new AbortController();
    const readSignal = signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal;
    this.client ??= this.factory ? undefined : createDynamoDBDocumentClient(this.config);
    const store = this.factory ? this.factory(actor.organizationId, readSignal) : new DashboardRepository(this.client!, this.config.DYNAMODB_TABLE_NAME, actor.organizationId, readSignal);
    const readStartedAt = new Date().toISOString(); let total = 0, queryCount = 0;
    const collect = async <T>(read: (cursor?: string) => Promise<{ items: T[]; cursor?: string }>): Promise<T[]> => {
      const values: T[] = []; const cursors = new Set<string>(); let cursor: string | undefined;
      do { readSignal.throwIfAborted(); const page = await read(cursor); queryCount++; total += page.items.length;
        if (total > this.config.DASHBOARD_MAX_RECORDS || queryCount > 1000 || page.cursor && cursors.has(page.cursor)) throw new AppError(503, 'DASHBOARD_DATA_LIMIT', 'Report exceeds the supported read budget; narrow the operational dataset');
        if (page.cursor) cursors.add(page.cursor); values.push(...page.items); cursor = page.cursor;
      } while (cursor); return values;
    };
    const records: DashboardRecords = { Organization: [], User: [], Shelter: [], CollectionCentre: [], Inventory: [], Donation: [], Volunteer: [], Allocation: [], Delivery: [], AuditLog: [] };
    const types: EntityType[] = actor.role === 'DONOR' ? ['Donation', 'CollectionCentre'] : actor.role === 'NGO_ADMIN' ? ['Shelter', 'CollectionCentre', 'Inventory', 'Donation', 'Volunteer', 'Allocation', 'Delivery'] : ['Shelter', 'CollectionCentre', 'Allocation', 'Delivery', ...(actor.role === 'VOLUNTEER' ? ['Volunteer' as const] : [])];
    if (history) types.push('AuditLog');
    const jobs: (() => Promise<void>)[] = types.map(type => async () => { const rows = await collect(cursor => store.repo(type).list({ limit: 100, ...(cursor ? { cursor } : {}) }));
      if (rows.some(r => r.organizationId !== actor.organizationId || r.deletedAt)) throw new AppError(404, 'RESOURCE_UNAVAILABLE', 'Resource unavailable');
      const unique = new Map(rows.map(r => [r.id, r])); if (unique.size !== rows.length) throw new AppError(409, 'DASHBOARD_CHANGED', 'Records changed while reading; refresh the report');
      (records[type] as Entities[EntityType][]) = [...unique.values()]; });
    let events: DeliveryHistory[] = [], movements: InventoryMovement[] = [], assignment: string | undefined;
    if (history && actor.role !== 'DONOR') jobs.push(async () => { events = await collect(c => store.history(100, c)); });
    if (history && actor.role === 'NGO_ADMIN') jobs.push(async () => { movements = await collect(c => store.movements(100, c)); });
    if (actor.role === 'VOLUNTEER') jobs.push(async () => { assignment = await store.assignment(actor.userId); queryCount++; });
    let next = 0, failed = false, failure: unknown;
    await Promise.allSettled(Array.from({ length: Math.min(3, jobs.length) }, async () => {
      try { while (next < jobs.length) { readSignal.throwIfAborted(); await jobs[next++]!(); } }
      catch (error) { if (!failed) { failed = true; failure = error; cancel.abort(); } }
    }));
    if (failed) { if (failure instanceof z.ZodError) throw new AppError(422, 'DASHBOARD_INVALID_DATA', 'Required reporting data is missing or invalid'); throw failure; }
    if ([...events, ...movements].some(r => r.organizationId !== actor.organizationId)) throw new AppError(404, 'RESOURCE_UNAVAILABLE', 'Resource unavailable');
    const fingerprint = requestFingerprint([Object.fromEntries(types.map(t => [t, records[t].map(r => [r.id, r.version]).sort()])), events.map(e => [e.eventId, e.timestamp]).sort(), movements.map(m => [m.movementId, m.timestamp]).sort(), assignment]);
    return { records, history: events, movements, assignment, readStartedAt, readCompletedAt: new Date().toISOString(), queryCount, fingerprint,
      warnings: ['Individually consistent reads are not an atomic database snapshot.', 'Physical units and donor-to-shelter attribution are not recorded.'] };
  }
}
export function readonlyRepositories(data: DashboardData) {
  return { repo<K extends EntityType>(type: K): ReadRepository<K> { return {
    get: async id => data.records[type].find(r => r.id === id), all: async () => data.records[type],
    list: async (options = {}) => { const rows = data.records[type].filter(r => !options.cursor || r.id > options.cursor).toSorted((a, b) => a.id.localeCompare(b.id)), items = rows.slice(0, options.limit ?? 100);
      return { items, ...(rows.length > items.length ? { cursor: items.at(-1)!.id } : {}) }; },
  }; } };
}
export function authorizedShelters(data: DashboardData, actor: AuthContext) {
  return data.records.Shelter.filter(s => actor.role === 'NGO_ADMIN' || actor.role === 'SHELTER_MANAGER' && s.assignedManagerId === actor.userId);
}
export function validateReportScope(data: DashboardData, actor: AuthContext, query: Pick<AnalyticsQuery, 'shelterId' | 'collectionCentreId'>) {
  const unavailable = () => new AppError(404, 'RESOURCE_UNAVAILABLE', 'Resource unavailable');
  if (query.shelterId) {
    if (actor.role === 'DONOR') throw new AppError(403, 'FORBIDDEN', 'Access denied');
    const shelter = data.records.Shelter.find(s => s.id === query.shelterId); if (!shelter || actor.role === 'SHELTER_MANAGER' && shelter.assignedManagerId !== actor.userId) throw unavailable();
    if (actor.role === 'VOLUNTEER') { const profiles = data.records.Volunteer.filter(v => v.userId === actor.userId); if (!data.records.Delivery.some(d => profiles.some(v => v.id === d.volunteerId) && d.shelterId === shelter.id)) throw unavailable(); }
  }
  if (query.collectionCentreId) {
    if (actor.role === 'SHELTER_MANAGER') throw new AppError(403, 'FORBIDDEN', 'Access denied');
    const centre = data.records.CollectionCentre.find(c => c.id === query.collectionCentreId); if (!centre || actor.role === 'DONOR' && centre.status !== 'ACTIVE') throw unavailable();
    if (actor.role === 'VOLUNTEER' && !data.records.Delivery.some(d => d.collectionCentreId === centre.id && data.records.Volunteer.some(v => v.userId === actor.userId && v.id === d.volunteerId))) throw unavailable();
  }
}
