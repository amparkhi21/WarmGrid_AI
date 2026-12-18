import { vi } from 'vitest';
import { createApp } from '../../src/app';
import { AuthService } from '../../src/auth/service';
import { createCognitoTokenVerifier } from '../../src/auth/cognito';
import { buildDemoData, DEMO_ORGANIZATION_ID } from '../../src/database/demo-data';
import { authDemoUsers } from '../../src/database/auth-demo';
import { type Entities, type EntityType } from '../../src/models/entities';
import type { ListOptions } from '../../src/repositories/entity-repository';
import type { ManagementChange, ManagementStore } from '../../src/repositories/management-repository';
import { ManagementService } from '../../src/services/management-service';
import { AppError } from '../../src/utils/app-error';
import { cognitoConfig, jwt, jwks, memoryStore } from './auth';

export const shelterBody = (changes: Record<string, unknown> = {}) => ({
  id: 'SH-NEW', name: 'Fictional Test Shelter', address: '14 Fiction Lane', city: 'Demo City', state: 'Demo State',
  lat: 28.6, lng: 77.2, maxCapacity: 100, currentOccupancy: 90, vulnerablePopulation: 15, risk: 'High', temp: 4,
  requirements: [{ resourceType: 'BLANKET', requiredQuantity: 100, availableQuantity: 30 }, { resourceType: 'JACKET', requiredQuantity: 60, availableQuantity: 10 }],
  ...changes,
});
export const centreBody = (changes: Record<string, unknown> = {}) => ({ id: 'CC-NEW', name: 'Fictional Test Centre',
  address: '20 Fiction Lane', city: 'Demo City', state: 'Demo State', lat: 28.6, lng: 77.2, ...changes });
export const authHeader = (sub = 'cognito-admin') => `Bearer ${jwt({ sub })}`;

export function managementFixture() {
  const data = new Map<string, unknown>();
  const key = (org: string, type: EntityType, id: string) => `${org}:${type}:${id}`;
  const set = <K extends EntityType>(type: K, entity: Entities[K]) => { data.set(key(entity.organizationId, type, entity.id), structuredClone(entity)); };
  const get = <K extends EntityType>(type: K, id: string, org = DEMO_ORGANIZATION_ID) => structuredClone(data.get(key(org, type, id))) as Entities[K] | undefined;
  for (const record of buildDemoData()) set(record.type, record.entity);
  for (const user of authDemoUsers()) set('User', user);
  set('Shelter', { ...get('Shelter', 'SH-105')!, assignedManagerId: 'USR-MANAGER' });
  const all = <K extends EntityType>(org: string, type: K): Entities[K][] => [...data.entries()]
    .filter(([entry]) => entry.startsWith(`${org}:${type}:`)).map(([, item]) => structuredClone(item) as Entities[K]).filter((r) => !r.deletedAt).sort((a, b) => a.id.localeCompare(b.id));
  const commit = vi.fn(async (change: ManagementChange) => {
    const current = get(change.type, change.entity.id, change.actor.organizationId);
    if (change.expectedVersion === undefined ? Boolean(current) : current?.version !== change.expectedVersion) throw new AppError(409, 'STALE_VERSION', 'Version conflict');
    set(change.type, change.entity);
    for (const audit of change.audits) set('AuditLog', audit);
  });
  const factory = (org: string): ManagementStore => ({
    repo<K extends EntityType>(type: K) {
      return { get: async (id: string) => { const value = get(type, id, org); return value?.deletedAt ? undefined : value; },
        all: async () => all(org, type),
        list: async (options: ListOptions = {}) => {
          const items = all(org, type).filter((r) => (!options.status || r.status === options.status)
            && (!options.relatedId || ('risk' in r && r.risk === options.relatedId)) && (!options.cursor || r.id > options.cursor));
          const selected = items.slice(0, options.limit ?? 25);
          return { items: selected, ...(items.length > selected.length ? { cursor: selected.at(-1)!.id } : {}) };
        } };
    }, fence: async () => 0, commit,
  });
  const config = cognitoConfig({ AUTH_RATE_LIMIT_PER_MINUTE: '6000' });
  const trusted = memoryStore();
  const serviceAuth = new AuthService(config, { verifier: createCognitoTokenVerifier(config, jwks), store: {
    getBinding: trusted.store.getBinding,
    getUser: async (org, id) => get('User', id, org), getOrganization: async (org) => get('Organization', org, org),
  } });
  const logger = { info: vi.fn(), error: vi.fn() };
  const service = new ManagementService(config, factory);
  return { app: createApp(config, logger, serviceAuth, service), service, serviceAuth, data, get, set, all, commit, logger,
    actor: () => serviceAuth.authenticate(jwt()) };
}
