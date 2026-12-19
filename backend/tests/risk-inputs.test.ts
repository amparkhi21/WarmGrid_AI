import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { assertDemoRiskTarget, planDemoRisk } from '../src/database/demo-risk';
import { calculateShortages, recordedRequirements } from '../src/services/management-calculations';
import { aiExamples, aiFixture } from './helpers/ai';
import { authHeader, managementFixture, shelterBody } from './helpers/management';
import { demoConfig } from './helpers/auth';

describe('explicit risk input writes', () => {
  it('preserves unknown vulnerability and omitted resource categories on create', async () => {
    const f = managementFixture(), body = shelterBody();
    const { vulnerablePopulation: _unknown, ...input } = body;
    const result = await request(f.app).post('/api/v1/shelters').set('Authorization', authHeader()).send(input);
    expect(result.status).toBe(201);
    expect(result.body.data.vulnerablePopulation).toBeNull();
    expect(result.body.data.missingResourceTypes).toEqual(['SWEATER', 'GLOVES', 'SOCKS', 'OTHER']);
    expect(f.get('Shelter', 'SH-NEW')!.requirements).toHaveLength(2);
  });
  it('does not infer either quantity when creating a requirement', async () => {
    const f = managementFixture();
    const result = await request(f.app).post('/api/v1/shelters').set('Authorization', authHeader())
      .send(shelterBody({ requirements: [{ resourceType: 'BLANKET', requiredQuantity: 10 }] }));
    expect(result.status).toBe(400); expect(f.commit).not.toHaveBeenCalled();
  });
  it('requires both quantities to introduce an unknown resource and preserves unrelated missing inputs', async () => {
    const f = managementFixture(), url = '/api/v1/shelters/SH-105/requirements';
    expect((await request(f.app).patch(url).set('Authorization', authHeader()).send({ version: 1,
      requirements: [{ resourceType: 'JACKET', requiredQuantity: 0 }] })).status).toBe(400);
    const result = await request(f.app).patch(url).set('Authorization', authHeader()).send({ version: 1,
      requirements: [{ resourceType: 'JACKET', requiredQuantity: 0, availableQuantity: 0 }] });
    expect(result.status).toBe(200);
    expect(result.body.data.recordedRequirements).toEqual([
      { resourceType: 'BLANKET', requiredQuantity: 0, availableQuantity: 0 },
      { resourceType: 'JACKET', requiredQuantity: 0, availableQuantity: 0 },
    ]);
    expect(f.get('Shelter', 'SH-105')!.requirements).toHaveLength(2);
  });
  it('maps all complete inputs, preserves explicit zeros, and allows emergency overcrowding', async () => {
    const f = aiFixture(), legacy = f.get('Shelter', 'SH-105')!;
    const enriched = planDemoRisk(legacy);
    f.set('Shelter', { ...enriched, maxCapacity: 20, vulnerablePopulation: 0 });
    const snap = await f.snapshots.build(await f.actor(), ['SH-105']);
    expect(snap.metadata.dataCompleteness).toBe('COMPLETE');
    expect(snap.shelters[0]).toMatchObject({ people: 40, maxCapacity: 20, vulnerablePopulation: 0 });
    expect(snap.shelters[0]!.requirements!.find(r => r.resourceType === 'OTHER')).toMatchObject({ requiredQuantity: 0, availableQuantity: 0, confirmedIncomingQuantity: 0 });
    expect(snap.incoming).toEqual([]);
  });
  it('recognizes five explicit non-blanket categories plus verified legacy blanket aliases as complete', async () => {
    const f = aiFixture(), s = planDemoRisk(f.get('Shelter', 'SH-105')!);
    f.set('Shelter', { ...s, requirements: s.requirements!.filter(r => r.resourceType !== 'BLANKET') });
    const snapshot = await f.snapshots.build(await f.actor(), ['SH-105']);
    expect(snapshot.metadata.dataCompleteness).toBe('COMPLETE');
    expect(snapshot.shelters[0]!.requirements).toHaveLength(6);
  });
});

describe('authoritative incoming accounting', () => {
  it('counts allocation and matching delivery once, without reducing physical quantities', async () => {
    const f = aiFixture(), s = planDemoRisk(f.get('Shelter', 'SH-101')!);
    f.set('Shelter', s);
    const snap = await f.snapshots.build(await f.actor(), ['SH-101']);
    expect(snap.shelters[0]!.requirements![0]).toMatchObject({ requiredQuantity: 180, availableQuantity: 0,
      confirmedIncomingQuantity: 80, physicalShortage: 180, netUnmetDemand: 100 });
    expect(snap.incoming.map(i => i.quantity)).toEqual([80]);
    expect(snap.metadata.warnings.join(' ')).toContain('no recorded arrival time');
  });
  it.each(['CANCELLED', 'RETURNED', 'DELIVERED'] as const)('blocks contradictory %s delivery commitments', async status => {
    const f = aiFixture(); f.set('Delivery', { ...f.get('Delivery', 'DL-1')!, status });
    await expect(f.snapshots.build(await f.actor(), ['SH-101'])).rejects.toHaveProperty('code', 'AI_COMMITMENT_INCONSISTENT');
  });
  it.each(['RETURNED', 'DELIVERED'] as const)('does not count terminal %s custody under a nonterminal status', async custodyStatus => {
    const f = aiFixture(); f.set('Delivery', { ...f.get('Delivery', 'DL-1')!, custodyStatus });
    expect(calculateShortages(f.get('Shelter', 'SH-101')!, f.all('NGO-DEMO-001', 'Allocation'), f.all('NGO-DEMO-001', 'Delivery'))[0]!.confirmedIncomingQuantity).toBe(0);
    await expect(f.snapshots.build(await f.actor(), ['SH-101'])).rejects.toHaveProperty('code', 'AI_COMMITMENT_INCONSISTENT');
  });
  it('retains mismatched destination links in single-shelter reads and blocks them', async () => {
    const f = aiFixture(); f.set('Delivery', { ...f.get('Delivery', 'DL-1')!, shelterId: 'SH-102' });
    await expect(f.snapshots.build(await f.actor(), ['SH-101'])).rejects.toHaveProperty('code', 'AI_COMMITMENT_INCONSISTENT');
  });
  it('rejects duplicate delivery commitments and missing explicit delivery references', async () => {
    const f = aiFixture(); f.set('Delivery', { ...f.get('Delivery', 'DL-1')!, id: 'DUPLICATE' });
    await expect(f.snapshots.build(await f.actor(), ['SH-101'])).rejects.toHaveProperty('code', 'AI_COMMITMENT_INCONSISTENT');
    const other = aiFixture(); other.set('Allocation', { ...other.get('Allocation', 'AL-1')!, deliveryId: 'MISSING' });
    await expect(other.snapshots.build(await other.actor(), ['SH-101'])).rejects.toHaveProperty('code', 'AI_COMMITMENT_INCONSISTENT');
  });
  it('excludes cancelled allocations with cancelled deliveries and completed stock already in shelter totals', async () => {
    const f = aiFixture(); f.set('Allocation', { ...f.get('Allocation', 'AL-1')!, status: 'CANCELLED' });
    f.set('Delivery', { ...f.get('Delivery', 'DL-1')!, status: 'CANCELLED' });
    expect((await f.snapshots.build(await f.actor(), ['SH-101'])).incoming).toEqual([]);
    const completed = await f.snapshots.build(await f.actor(), ['SH-103']);
    expect(completed.incoming).toEqual([]); expect(completed.shelters[0]!.received).toBe(40);
  });
});

describe('weather freshness remains authoritative', () => {
  it.each([true, false])('does not cache expired weather even when isStale is %s', async isStale => {
    const f = aiFixture();
    f.http.mockImplementation(async () => Response.json({ success: true, message: 'Expired weather fixture', data: {
      ...structuredClone(aiExamples.weather), isStale, expiresAt: new Date(Date.now() - 1000).toISOString(),
    } }));
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await f.ai.weather(await f.actor(), ['SH-101'], 24, false, false, { requestId: 'expired-weather' });
      expect(result.backendCacheHit).toBe(false);
      expect(result.result).toMatchObject({ isStale });
    }
    expect(f.http).toHaveBeenCalledTimes(2);
  });
});

describe('guarded fictional demo enrichment planning', () => {
  it('is idempotent for all five original shelters and preserves legacy blanket totals', () => {
    const f = aiFixture();
    for (const id of ['SH-101', 'SH-102', 'SH-103', 'SH-104', 'SH-105']) {
      const before = f.get('Shelter', id)!, after = planDemoRisk(before);
      expect(planDemoRisk(after)).toBe(after); expect(recordedRequirements(after)).toHaveLength(6);
      expect(after).toMatchObject({ people: before.people, needed: before.needed, received: before.received, name: before.name });
      expect(after.assignedManagerId).toBe(before.assignedManagerId);
      expect(after.version).toBe(before.version + 1);
    }
  });
  it.each([{ isDemo: false }, { organizationId: 'OTHER' }, { id: 'SH-OTHER' }, { name: 'Real Shelter' }, { people: 999 }])('rejects non-demo or incompatible records %j', changes => {
    const f = aiFixture(); expect(() => planDemoRisk({ ...f.get('Shelter', 'SH-101')!, ...changes })).toThrow();
  });
  it('preserves already-known inputs and explicit zero quantities', () => {
    const f = aiFixture(), before = { ...f.get('Shelter', 'SH-101')!, maxCapacity: 300, vulnerablePopulation: 0,
      requirements: [{ resourceType: 'OTHER' as const, requiredQuantity: 0, availableQuantity: 7 }] };
    const after = planDemoRisk(before);
    expect(after).toMatchObject({ maxCapacity: 300, vulnerablePopulation: 0 });
    expect(after.requirements!.find(r => r.resourceType === 'OTHER')).toEqual(before.requirements[0]);
  });
  it.each(['http://example.com:8001', 'http://127.0.0.1:8000'])('rejects unsafe endpoint %s before I/O', endpoint => {
    expect(() => assertDemoRiskTarget({ ...demoConfig(), DYNAMODB_ENDPOINT: endpoint })).toThrow();
  });
});
