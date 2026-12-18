import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildDemoData, DEMO_ORGANIZATION_ID } from '../src/database/demo-data';
import { parseEntity } from '../src/models/entities';
import { calculateShortages, inventorySummary, safeQuantitySum } from '../src/services/management-calculations';
import { toFrontendShelter } from '../src/integrations/frontend-dto';
import { authHeader, centreBody, managementFixture, shelterBody } from './helpers/management';

const shelters = '/api/v1/shelters', centres = '/api/v1/collection-centres';
describe('resource shortage and inventory calculations', () => {
  const seed = buildDemoData();
  const allocations = seed.filter((r) => r.type === 'Allocation').map((r) => parseEntity('Allocation', r.entity));
  const deliveries = seed.filter((r) => r.type === 'Delivery').map((r) => parseEntity('Delivery', r.entity));
  const shelter = parseEntity('Shelter', seed.find((r) => r.type === 'Shelter')!.entity);
  it('counts one allocation once rather than adding its delivery quantity again', () => {
    const result = calculateShortages(shelter, allocations, [...deliveries, { ...deliveries[0]!, id: 'DUPLICATE-LINK' }]);
    expect(result).toHaveLength(6);
    expect(result[0]).toEqual({ resourceType: 'BLANKET', requiredQuantity: 180, availableQuantity: 0,
      confirmedIncomingQuantity: 80, physicalShortage: 180, netUnmetDemand: 100 });
  });
  it('supports confirmed allocations before a delivery row exists', () => {
    expect(calculateShortages(shelter, allocations, [])[0]?.confirmedIncomingQuantity).toBe(80);
  });
  it('ignores cancelled, completed, archived and foreign organization allocations', () => {
    for (const changed of [{ status: 'CANCELLED' }, { status: 'DELIVERED' }, { deletedAt: new Date().toISOString() }, { organizationId: 'FOREIGN' }] as const) {
      expect(calculateShortages(shelter, [{ ...allocations[0]!, ...changed }], deliveries)[0]?.confirmedIncomingQuantity).toBe(0);
    }
  });
  it('does not credit orphan, mismatched or completed delivery links as incoming', () => {
    expect(calculateShortages(shelter, [], deliveries)[0]?.confirmedIncomingQuantity).toBe(0);
    expect(calculateShortages(shelter, allocations, [{ ...deliveries[0]!, quantity: 999 }])[0]?.confirmedIncomingQuantity).toBe(0);
    expect(calculateShortages(shelter, allocations, [{ ...deliveries[0]!, status: 'Delivered' }])[0]?.confirmedIncomingQuantity).toBe(0);
  });
  it('floors physical shortage and net unmet demand at zero', () => {
    expect(calculateShortages({ ...shelter, needed: 10, received: 20 }, allocations, deliveries)[0]).toMatchObject({ physicalShortage: 0, netUnmetDemand: 0 });
    expect(calculateShortages({ ...shelter, needed: 10 }, allocations, deliveries)[0]?.netUnmetDemand).toBe(0);
  });
  it('keeps resources and warehouse inventories separate', () => {
    const richer = { ...shelter, needed: 10, received: 1, requirements: [
      { resourceType: 'BLANKET' as const, requiredQuantity: 10, availableQuantity: 1 },
      { resourceType: 'JACKET' as const, requiredQuantity: 30, availableQuantity: 5 },
    ] };
    const result = calculateShortages(richer, allocations, deliveries);
    expect(result.find((r) => r.resourceType === 'JACKET')).toMatchObject({ availableQuantity: 5, physicalShortage: 25, confirmedIncomingQuantity: 0 });
    const inventory = seed.filter((r) => r.type === 'Inventory').map((r) => parseEntity('Inventory', r.entity));
    expect(inventorySummary(DEMO_ORGANIZATION_ID, 'CC-1', inventory).totals).toEqual({ availableQuantity: 570, reservedQuantity: 80, inTransitQuantity: 0, receivedQuantity: 680, distributedQuantity: 30 });
  });
  it('uses zero summaries when a centre has no inventory and rejects unsafe total precision', () => {
    expect(inventorySummary(DEMO_ORGANIZATION_ID, 'EMPTY', []).resources).toHaveLength(6);
    expect(inventorySummary(DEMO_ORGANIZATION_ID, 'EMPTY', []).totals.availableQuantity).toBe(0);
    expect(() => safeQuantitySum([Number.MAX_SAFE_INTEGER, 1])).toThrow();
  });
});

describe('authenticated management HTTP validation and policy', () => {
  it('creates, retrieves and updates a shelter without resetting omitted fields', async () => {
    const f = managementFixture();
    const created = await request(f.app).post(shelters).set('Authorization', authHeader()).send(shelterBody());
    expect(created.status).toBe(201); expect(created.body.data.version).toBe(1);
    const get = await request(f.app).get(`${shelters}/SH-NEW`).set('Authorization', authHeader());
    expect(get.status).toBe(200); expect(get.body.data).toMatchObject({ people: 90, needed: 100, received: 30, maxCapacity: 100, overCapacity: false });
    const updated = await request(f.app).patch(`${shelters}/SH-NEW`).set('Authorization', authHeader()).send({ version: 1, name: 'Renamed Shelter' });
    expect(updated.status).toBe(200); expect(updated.body.data).toMatchObject({ name: 'Renamed Shelter', people: 90, currentOccupancy: 90, risk: 'High', temp: 4, version: 2 });
    expect(f.all(DEMO_ORGANIZATION_ID, 'AuditLog').map((a) => a.action)).toEqual(expect.arrayContaining(['SHELTER_CREATED', 'SHELTER_UPDATED']));
  });
  it('represents overcapacity explicitly rather than rejecting emergency occupancy', async () => {
    const f = managementFixture();
    const response = await request(f.app).post(shelters).set('Authorization', authHeader()).send(shelterBody({ currentOccupancy: 150, vulnerablePopulation: 110 }));
    expect(response.status).toBe(201); expect(response.body.data.overCapacity).toBe(true);
  });
  it.each([
    { name: ' ' }, { address: '' }, { city: ' ' }, { state: '' }, { name: 'x'.repeat(201) }, { address: 'x'.repeat(501) },
    { lat: 91 }, { lng: -181 }, { maxCapacity: 0 }, { maxCapacity: 1.5 }, { currentOccupancy: -1 },
    { vulnerablePopulation: 91 }, { status: 'DELETED' }, { organizationId: 'OTHER' }, { role: 'NGO_ADMIN' },
    { isDemo: true }, { version: 7 }, { createdAt: '2026-12-01T00:00:00.000Z' }, { creationRequestHash: 'x' },
    { requirements: [{ resourceType: 'FOOD', requiredQuantity: 2 }] },
    { requirements: [{ resourceType: 'BLANKET', requiredQuantity: -1 }] },
    { requirements: [{ resourceType: 'BLANKET', availableQuantity: 1.5 }] },
    { requirements: [{ resourceType: 'BLANKET', confirmedIncomingQuantity: 100 }] },
    { requirements: [{ resourceType: 'BLANKET' }, { resourceType: 'BLANKET' }] },
  ])('rejects invalid shelter input and mass assignment', async (changes) => {
    const f = managementFixture();
    expect((await request(f.app).post(shelters).set('Authorization', authHeader()).send(shelterBody(changes))).status).toBe(400);
    expect(f.commit).not.toHaveBeenCalled();
  });
  it('provides conditional idempotent creation for stable caller IDs', async () => {
    const f = managementFixture();
    expect((await request(f.app).post(shelters).set('Authorization', authHeader()).send(shelterBody())).status).toBe(201);
    const auditCount = f.all(DEMO_ORGANIZATION_ID, 'AuditLog').length;
    expect((await request(f.app).post(shelters).set('Authorization', authHeader()).send(shelterBody())).status).toBe(200);
    expect(f.all(DEMO_ORGANIZATION_ID, 'AuditLog')).toHaveLength(auditCount);
    expect((await request(f.app).post(shelters).set('Authorization', authHeader()).send(shelterBody({ name: 'Conflicting name' }))).status).toBe(409);
  });
  it('updates selected requirement quantities and preserves other resources and warehouse stock', async () => {
    const f = managementFixture(); await request(f.app).post(shelters).set('Authorization', authHeader()).send(shelterBody());
    const before = f.all(DEMO_ORGANIZATION_ID, 'Inventory');
    const result = await request(f.app).patch(`${shelters}/SH-NEW/requirements`).set('Authorization', authHeader())
      .send({ version: 1, requirements: [{ resourceType: 'BLANKET', requiredQuantity: 120 }] });
    expect(result.status).toBe(200); expect(result.body.data).toMatchObject({ needed: 120, received: 30, version: 2 });
    expect(result.body.data.requirements.find((r: { resourceType: string }) => r.resourceType === 'JACKET')).toMatchObject({ requiredQuantity: 60, availableQuantity: 10 });
    expect(f.all(DEMO_ORGANIZATION_ID, 'Inventory')).toEqual(before);
  });
  it.each([
    { version: 0, requirements: [{ resourceType: 'BLANKET', requiredQuantity: 3 }] },
    { version: 1, requirements: [] }, { version: 1, requirements: [{ resourceType: 'BLANKET' }] },
    { version: 1, requirements: [{ resourceType: 'BLANKET', requiredQuantity: 1 }, { resourceType: 'BLANKET', availableQuantity: 2 }] },
    { version: 1, requirements: [{ resourceType: 'OTHER', availableQuantity: -1 }] },
    { version: 1, requirements: [{ resourceType: 'BLANKET', confirmedIncomingQuantity: 1000 }] },
    { version: 1, requirements: [{ resourceType: 'FOOD', requiredQuantity: 1 }] },
  ])('rejects invalid requirement updates', async (body) => {
    const f = managementFixture();
    expect((await request(f.app).patch(`${shelters}/SH-105/requirements`).set('Authorization', authHeader()).send(body)).status).toBe(400);
  });
  it('lets the assigned manager view, edit occupancy/details and update requirements', async () => {
    const f = managementFixture(), authorization = authHeader('cognito-manager');
    const listed = await request(f.app).get(shelters).set('Authorization', authorization);
    expect(listed.body.data.items.map((r: { id: string }) => r.id)).toEqual(['SH-105']);
    const updated = await request(f.app).patch(`${shelters}/SH-105`).set('Authorization', authorization)
      .send({ version: 1, currentOccupancy: 50, vulnerablePopulation: 10, address: 'New fictional address' });
    expect(updated.status).toBe(200); expect(updated.body.data.people).toBe(50);
    const requirements = await request(f.app).patch(`${shelters}/SH-105/requirements`).set('Authorization', authorization)
      .send({ version: 2, requirements: [{ resourceType: 'BLANKET', requiredQuantity: 40, availableQuantity: 5 }] });
    expect(requirements.status).toBe(200);
    expect((await request(f.app).get(`${shelters}/SH-105/shortages`).set('Authorization', authorization)).body.data.resources[0]).toMatchObject({ physicalShortage: 35, netUnmetDemand: 35 });
  });
  it.each([{ assignedManagerId: 'USR-MANAGER' }, { assignedManagerId: null }, { status: 'INACTIVE' }, { maxCapacity: 500 }, { risk: 'Low' }])('denies manager administrative fields', async (changes) => {
    const f = managementFixture();
    expect((await request(f.app).patch(`${shelters}/SH-105`).set('Authorization', authHeader('cognito-manager')).send({ version: 1, ...changes })).status).toBe(403);
    expect(f.commit).not.toHaveBeenCalled();
  });
  it('hides unassigned and foreign shelters and rejects manager shelter creation', async () => {
    const f = managementFixture(), authorization = authHeader('cognito-manager');
    expect((await request(f.app).get(`${shelters}/SH-101`).set('Authorization', authorization)).status).toBe(404);
    expect((await request(f.app).patch(`${shelters}/SH-101`).set('Authorization', authorization).send({ version: 1, name: 'Unauthorized' })).status).toBe(404);
    expect((await request(f.app).post(shelters).set('Authorization', authorization).send(shelterBody())).status).toBe(403);
    f.set('Shelter', { ...f.get('Shelter', 'SH-105')!, id: 'FOREIGN', organizationId: 'OTHER-ORG' });
    expect((await request(f.app).get(`${shelters}/FOREIGN`).set('Authorization', authHeader())).status).toBe(404);
  });
  it.each(['USR-V1', 'USR-ADMIN', 'MISSING'])('rejects invalid manager %s without writing audits', async (id) => {
    const f = managementFixture();
    expect((await request(f.app).patch(`${shelters}/SH-101`).set('Authorization', authHeader()).send({ version: 1, assignedManagerId: id })).status).toBe(400);
    expect(f.commit).not.toHaveBeenCalled();
  });
  it('rejects inactive managers and validates occupancy after merging a patch', async () => {
    const f = managementFixture(); f.set('User', { ...f.get('User', 'USR-MANAGER')!, status: 'INACTIVE' });
    expect((await request(f.app).post(shelters).set('Authorization', authHeader()).send(shelterBody({ assignedManagerId: 'USR-MANAGER' }))).status).toBe(400);
    await request(f.app).post(shelters).set('Authorization', authHeader()).send(shelterBody());
    expect((await request(f.app).patch(`${shelters}/SH-NEW`).set('Authorization', authHeader()).send({ version: 1, currentOccupancy: 5 })).status).toBe(400);
  });
  it('returns 409 for stale versions and blocks deactivation with unresolved work', async () => {
    const f = managementFixture();
    expect((await request(f.app).patch(`${shelters}/SH-101`).set('Authorization', authHeader()).send({ version: 99, name: 'Stale' })).body.error.code).toBe('STALE_VERSION');
    expect((await request(f.app).patch(`${shelters}/SH-101`).set('Authorization', authHeader()).send({ version: 1, status: 'INACTIVE' })).body.error.code).toBe('ACTIVE_WORK_EXISTS');
    expect((await request(f.app).patch(`${centres}/CC-1`).set('Authorization', authHeader()).send({ version: 1, status: 'INACTIVE' })).status).toBe(409);
  });
  it('safely deactivates/reactivates clear facilities and records business events', async () => {
    const f = managementFixture();
    const deactivated = await request(f.app).patch(`${shelters}/SH-105`).set('Authorization', authHeader()).send({ version: 1, status: 'INACTIVE' });
    expect(deactivated.status).toBe(200);
    expect((await request(f.app).patch(`${shelters}/SH-105`).set('Authorization', authHeader('cognito-manager')).send({ version: 2, name: 'Closed change' })).status).toBe(409);
    expect((await request(f.app).patch(`${shelters}/SH-105`).set('Authorization', authHeader()).send({ version: 2, status: 'ACTIVE' })).status).toBe(200);
    expect(f.all(DEMO_ORGANIZATION_ID, 'AuditLog').map((a) => a.action)).toContain('SHELTER_DEACTIVATED');
  });
  it('searches/filter pages and binds cursors to actor and query', async () => {
    const f = managementFixture();
    await request(f.app).post(shelters).set('Authorization', authHeader()).send(shelterBody());
    const found = await request(f.app).get(shelters).query({ search: 'fictional', city: 'demo city', state: 'Demo State', risk: 'High', status: 'ACTIVE' }).set('Authorization', authHeader());
    expect(found.body.data.items.map((r: { id: string }) => r.id)).toEqual(['SH-NEW']);
    const first = await request(f.app).get(shelters).query({ limit: 1 }).set('Authorization', authHeader());
    expect(first.body.data.nextCursor).toBeTruthy();
    const next = await request(f.app).get(shelters).query({ limit: 1, cursor: first.body.data.nextCursor }).set('Authorization', authHeader());
    expect(next.body.data.items[0].id).not.toBe(first.body.data.items[0].id);
    expect((await request(f.app).get(shelters).query({ limit: 1, search: 'Changed', cursor: first.body.data.nextCursor }).set('Authorization', authHeader())).status).toBe(400);
    expect((await request(f.app).get(shelters).query({ limit: 1, cursor: first.body.data.nextCursor }).set('Authorization', authHeader('cognito-manager'))).status).toBe(400);
  });
  it.each([{ limit: 0 }, { limit: 101 }, { limit: 'bad' }, { cursor: 'bad' }, { status: 'deleted' }, { risk: 'Extreme' }, { city: '' }, { organizationId: 'OTHER' }])('rejects invalid search input', async (query) => {
    const f = managementFixture(); expect((await request(f.app).get(shelters).query(query).set('Authorization', authHeader())).status).toBe(400);
  });
  it('preserves legacy/frontend projections and explicitly returns unknown legacy profile fields', async () => {
    const f = managementFixture(); const original = f.get('Shelter', 'SH-101')!;
    const response = await request(f.app).get(`${shelters}/SH-101`).set('Authorization', authHeader());
    expect(response.body.data).toMatchObject(toFrontendShelter(original));
    expect(response.body.data).toMatchObject({ address: null, maxCapacity: null, overCapacity: null });
    expect(toFrontendShelter(original)).not.toHaveProperty('version');
  });
  it('creates, retrieves and updates a collection centre with read-only inventory', async () => {
    const f = managementFixture(); const before = f.all(DEMO_ORGANIZATION_ID, 'Inventory');
    expect((await request(f.app).post(centres).set('Authorization', authHeader()).send(centreBody())).status).toBe(201);
    expect((await request(f.app).post(centres).set('Authorization', authHeader()).send(centreBody())).status).toBe(200);
    expect((await request(f.app).patch(`${centres}/CC-NEW`).set('Authorization', authHeader()).send({ version: 1, address: 'Updated fictional address' })).status).toBe(200);
    expect((await request(f.app).get(`${centres}/CC-NEW`).set('Authorization', authHeader())).body.data.version).toBe(2);
    const inventory = await request(f.app).get(`${centres}/CC-1/inventory`).set('Authorization', authHeader());
    expect(inventory.body.data.totals.availableQuantity).toBe(570);
    await request(f.app).get(centres).set('Authorization', authHeader());
    expect(f.all(DEMO_ORGANIZATION_ID, 'Inventory')).toEqual(before);
    expect((await request(f.app).patch(`${centres}/CC-1/inventory`).set('Authorization', authHeader()).send({ availableQuantity: 999 })).status).toBe(404);
    expect((await request(f.app).patch(`${centres}/CC-1`).set('Authorization', authHeader()).send({ version: 1, inventory: [] })).status).toBe(400);
  });
  it.each([{ name: '' }, { address: '' }, { state: 'x'.repeat(101) }, { lat: 100 }, { status: 'CLOSED' }, { availableQuantity: 100 }, { organizationId: 'OTHER' }])('rejects invalid centre inputs', async (change) => {
    const f = managementFixture(); expect((await request(f.app).post(centres).set('Authorization', authHeader()).send(centreBody(change))).status).toBe(400);
  });
  it.each(['cognito-manager', 'cognito-volunteer', 'cognito-donor'])('denies centre management to %s', async (sub) => {
    const f = managementFixture();
    for (const path of [centres, `${centres}/CC-1`, `${centres}/CC-1/inventory`]) expect((await request(f.app).get(path).set('Authorization', authHeader(sub))).status).toBe(403);
  });
  it.each(['cognito-volunteer', 'cognito-donor'])('denies shelter management to %s', async (sub) => {
    const f = managementFixture();
    expect((await request(f.app).get(shelters).set('Authorization', authHeader(sub))).status).toBe(403);
    expect((await request(f.app).post(shelters).set('Authorization', authHeader(sub)).send(shelterBody())).status).toBe(403);
  });
  it('requires authentication and sanitizes internal failures', async () => {
    const f = managementFixture();
    expect((await request(f.app).get(shelters)).status).toBe(401);
    expect((await request(f.app).get(centres)).status).toBe(401);
    expect((await request(f.app).get(`${shelters}/%E0%A4%A`).set('Authorization', authHeader())).status).toBe(400);
    f.commit.mockRejectedValueOnce(new Error('private database password'));
    const failed = await request(f.app).post(shelters).set('Authorization', authHeader()).send(shelterBody());
    expect(failed.status).toBe(500); expect(failed.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(JSON.stringify([failed.body, f.logger.error.mock.calls])).not.toContain('private database password');
  });
});
