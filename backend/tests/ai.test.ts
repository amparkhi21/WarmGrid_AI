import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { aiExamples, aiFixture } from './helpers/ai';
import { authHeader } from './helpers/management';
import { requestFingerprint } from '../src/services/donation-service';
import { allocationInput } from '../src/services/ai-snapshot';
const path = '/api/v1/ai';
describe('authorized backend AI routes and trusted snapshots', () => {
  it.each(['cognito-donor', 'cognito-volunteer'])('rejects management AI access for %s', async subject => {
    const f = aiFixture(); const r = await request(f.app).get(`${path}/health`).set('Authorization', authHeader(subject)); expect(r.status).toBe(403); expect(f.http).not.toHaveBeenCalled();
  });
  it('requires verified authentication and does not accept client role escalation', async () => {
    const f = aiFixture(); expect((await request(f.app).get(`${path}/health`)).status).toBe(401);
    const r = await request(f.app).post(`${path}/allocation/recommend`).set('Authorization', authHeader('cognito-manager')).send({ role: 'NGO_ADMIN', organizationId: 'OTHER' });
    expect(r.status).toBe(403); expect(f.http).not.toHaveBeenCalled();
  });
  it('returns sanitized health and retains normal backend liveness during an AI outage', async () => {
    const f = aiFixture(); f.http.mockRejectedValue(new TypeError('private-service secret'));
    const r = await request(f.app).get(`${path}/health`).set('Authorization', authHeader());
    expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ available: false, code: 'AI_UNAVAILABLE' });
    expect(JSON.stringify(r.body)).not.toMatch(/private-service|secret|127\.0\.0\.1/);
    expect((await request(f.app).get('/api/v1/health')).status).toBe(200);
  });
  it('reports disabled integration while preserving existing business routes', async () => {
    const f = aiFixture({ AI_ENGINE_ENABLED: 'false' });
    expect((await request(f.app).get(`${path}/health`).set('Authorization', authHeader())).body.data.status).toBe('DISABLED');
    expect((await request(f.app).get(`${path}/risk/shelters/SH-105`).set('Authorization', authHeader())).status).toBe(503);
    expect((await request(f.app).get('/api/v1/shelters').set('Authorization', authHeader())).status).toBe(200);
  });
  it('permits assigned shelter managers and rejects unassigned or cross-tenant batches before upstream calls', async () => {
    const f = aiFixture(), header = authHeader('cognito-manager');
    const r = await request(f.app).get(`${path}/risk/shelters/SH-105`).set('Authorization', header); expect(r.status).toBe(200); expect(r.body.data.result.shelterId).toBe('SH-105');
    f.http.mockClear();
    expect((await request(f.app).get(`${path}/risk/shelters/SH-101`).set('Authorization', header)).status).toBe(404);
    expect((await request(f.app).post(`${path}/risk/batch`).set('Authorization', header).send({ shelterIds: ['SH-105', 'FOREIGN'] })).status).toBe(404);
    expect(f.http).not.toHaveBeenCalled();
  });
  it('uses real available inventory, maintains every accounting bucket and excludes pledged donations', async () => {
    const f = aiFixture(), actor = await f.actor();
    const snapshot = await f.snapshots.build(actor, undefined, true);
    const stock = snapshot.records.inventory.find(i => i.id === 'CC-1_BLANKET')!;
    expect(stock).toMatchObject({ availableQuantity: 390, reservedQuantity: 80, distributedQuantity: 30, receivedQuantity: 500 });
    expect(stock.receivedQuantity).toBe(stock.availableQuantity + stock.reservedQuantity + stock.inTransitQuantity + stock.distributedQuantity);
    expect(JSON.stringify(allocationInput(snapshot, actor.organizationId, {}))).not.toMatch(/Fictional Demo Donor|donor@|volunteerId/);
    expect(snapshot.metadata.transactional).toBe(false);
  });
  it('maps incoming once, preserves physical requirements and never subtracts shortages twice', async () => {
    const f = aiFixture(), snap = await f.snapshots.build(await f.actor(), ['SH-101']);
    expect(snap.incoming).toHaveLength(1); expect(snap.incoming[0]).toMatchObject({ allocationId: 'AL-1', quantity: 80 });
    expect(snap.shelters[0]).toMatchObject({ needed: 180, received: 0 });
    expect(snap.shelters[0]!.requirements).toBeUndefined();
    const r = await request(f.app).get(`${path}/demand/shelters/SH-101`).set('Authorization', authHeader()); expect(r.status).toBe(200);
    const input = JSON.parse(String(f.http.mock.calls.at(-1)![1]?.body)); expect(input.confirmedIncoming[0].quantity).toBe(80); expect(input.shelter.needed).toBe(180);
  });
  it('rejects inconsistent cancelled delivery commitments instead of inventing availability', async () => {
    const f = aiFixture(); f.set('Delivery', { ...f.get('Delivery', 'DL-1')!, status: 'CANCELLED' });
    await expect(f.snapshots.build(await f.actor(), ['SH-101'])).rejects.toHaveProperty('code', 'AI_COMMITMENT_INCONSISTENT');
  });
  it('does not fabricate missing vulnerability, capacity or non-blanket requirements', async () => {
    const f = aiFixture(), snap = await f.snapshots.build(await f.actor(), ['SH-101']);
    expect(snap.shelters[0]!.vulnerablePopulation).toBeUndefined(); expect(snap.shelters[0]!.maxCapacity).toBeUndefined(); expect(snap.metadata.warnings.join(' ')).toContain('incomplete');
  });
  it('returns unavailable for missing records and rejects arbitrary calculation results', async () => {
    const f = aiFixture();
    expect((await request(f.app).get(`${path}/risk/shelters/MISSING`).set('Authorization', authHeader())).status).toBe(404);
    expect((await request(f.app).post(`${path}/explain/risk`).set('Authorization', authHeader()).send({ shelterId: 'SH-105', riskScore: 100, context: {} })).status).toBe(400);
    expect(f.http).not.toHaveBeenCalled();
  });
  it('preserves read-only analysis and rejects organization injection', async () => {
    const f = aiFixture(), before = requestFingerprint([...f.data.entries()]);
    const r = await request(f.app).get(`${path}/risk/shelters/SH-101`).set('Authorization', authHeader()); expect(r.status).toBe(200);
    expect(requestFingerprint([...f.data.entries()])).toBe(before); expect(f.commit).not.toHaveBeenCalled();
    expect((await request(f.app).post(`${path}/allocation/recommend`).set('Authorization', authHeader()).send({ organizationId: 'FOREIGN' })).status).toBe(400);
    const headers = f.http.mock.calls[0]![1]!.headers as Record<string, string>; expect(headers.Authorization).toBeUndefined(); expect(headers.Cookie).toBeUndefined();
  });
  it('caches only safe weather reads and invalidates by source versions', async () => {
    const f = aiFixture(); const get = () => request(f.app).get(`${path}/weather/shelters/SH-101`).set('Authorization', authHeader());
    expect((await get()).body.data.backendCacheHit).toBe(false); expect((await get()).body.data.backendCacheHit).toBe(true); expect(f.http).toHaveBeenCalledTimes(1);
    f.set('Shelter', { ...f.get('Shelter', 'SH-101')!, version: 2 }); expect((await get()).body.data.backendCacheHit).toBe(false); expect(f.http).toHaveBeenCalledTimes(2);
  });
  it('limits expensive operations per authenticated user', async () => {
    const f = aiFixture({ AI_RATE_LIMIT_PER_MINUTE: '1' });
    await request(f.app).get(`${path}/health`).set('Authorization', authHeader());
    const r = await request(f.app).get(`${path}/health`).set('Authorization', authHeader()); expect(r.status).toBe(429); expect(r.headers['retry-after']).toBeDefined();
  });
  it('retains explicit partial weather failures and does not cache them', async () => {
    const f = aiFixture(); f.http.mockImplementation(async () => Response.json({ success: true, message: 'Partial weather', data: {
      results: [{ shelterId: 'SH-101', success: true, data: aiExamples.weather, error: null }, { shelterId: 'SH-102', success: false, data: null, error: { code: 'WEATHER_PROVIDER_UNAVAILABLE', message: 'Weather provider is unavailable' } }],
      successfulCount: 1, failedCount: 1, partial: true,
    } }));
    for (let i = 0; i < 2; i++) { const r = await request(f.app).post(`${path}/weather/batch`).set('Authorization', authHeader()).send({ shelterIds: ['SH-101', 'SH-102'] });
      expect(r.status).toBe(200); expect(r.body.data.result.partial).toBe(true); expect(r.body.data.result.failedCount).toBe(1); }
    expect(f.http).toHaveBeenCalledTimes(2);
  });
  it('rejects an otherwise valid response for another organization', async () => {
    const f = aiFixture(); f.http.mockResolvedValue(Response.json({ success: true, message: 'risk', data: { ...aiExamples.risk, organizationId: 'FOREIGN' } }));
    const r = await request(f.app).get(`${path}/risk/shelters/SH-101`).set('Authorization', authHeader()); expect(r.status).toBe(502); expect(r.body.error.code).toBe('AI_INVALID_RESPONSE');
  });
  it('follows every database cursor before describing snapshot completeness', async () => {
    const f = aiFixture(), base = f.get('Allocation', 'AL-1')!;
    for (let i = 0; i < 101; i++) f.set('Allocation', { ...base, id: `AL-PAGE-${i}`, shelterId: 'SH-ALLOCATION', status: 'PROPOSED' });
    const snap = await f.snapshots.build(await f.actor(), undefined, true);
    expect(snap.records.allocations).toHaveLength(105); expect(snap.metadata.sourceVersions.allocations).toHaveLength(105);
  });
  it('does not share weather cache entries between admin and manager scopes', async () => {
    const f = aiFixture();
    for (const subject of ['cognito-admin', 'cognito-manager']) expect((await request(f.app).get(`${path}/weather/shelters/SH-105`).set('Authorization', authHeader(subject))).status).toBe(200);
    expect(f.http).toHaveBeenCalledTimes(2);
  });
  it('rejects evidence subjects outside the manager calculation context', async () => {
    const f = aiFixture(), original = f.http.getMockImplementation()!;
    f.http.mockImplementation(async (url, init) => {
      const response = await original(url, init);
      if (!String(url).endsWith('/ai/assistant')) return response;
      const data = await response.json() as { data: { facts: { subjectId: string }[] } }; data.data.facts[0]!.subjectId = 'SH-101'; return Response.json(data);
    });
    const r = await request(f.app).post(`${path}/assistant/chat`).set('Authorization', authHeader('cognito-manager')).send({ question: 'Which shelter needs blankets?' });
    expect(r.status).toBe(502); expect(r.body.error.code).toBe('AI_INVALID_RESPONSE');
  });
  it('does not contact generation when Bedrock is enabled', async () => {
    const f = aiFixture(); f.http.mockResolvedValue(Response.json({ success: true, message: 'capabilities', data: { ...require('./fixtures/ai-engine.json').capabilities, bedrockEnabled: true } }));
    expect((await request(f.app).post(`${path}/assistant/chat`).set('Authorization', authHeader()).send({ question: 'risk' })).body.error.code).toBe('AI_PAID_INFERENCE_DISABLED'); expect(f.http).toHaveBeenCalledTimes(1);
  });
  it.each(['en', 'hi', 'hinglish'])('uses scoped authoritative context and honest fallback mode for %s', async language => {
    const f = aiFixture();
    const r = await request(f.app).post(`${path}/assistant/chat`).set('Authorization', authHeader('cognito-manager')).send({ question: 'Which shelter needs blankets?', language });
    expect(r.status).toBe(200); expect(r.body.data.result).toMatchObject({ generationMode: 'DETERMINISTIC_FALLBACK', providerExecution: 'NOT_CALLED', language });
    const input = JSON.parse(String(f.http.mock.calls.at(-1)![1]?.body)); expect(input.context.demands.map((d: { shelterId: string }) => d.shelterId)).toEqual(['SH-105']); expect(input.context.allocation).toBeUndefined(); expect(r.body.data.result.inventoryGrounding).toBeUndefined();
  });
  it.each(['en', 'hi', 'hinglish'])('answers blanket availability with attributed database quantities in %s', async language => {
    const f = aiFixture();
    const r = await request(f.app).post(`${path}/assistant/chat`).set('Authorization', authHeader()).send({ question: 'Hamare paas kitne blankets available hain?', language });
    expect(r.status).toBe(200); expect(r.body.data.result.answerGenerationMode).toBe('BACKEND_DATABASE_FACT_TEMPLATE');
    expect(r.body.data.result.inventoryGrounding.quantities.BLANKET).toBe(710); expect(r.body.data.result.answer).toContain('710');
  });
  it('rejects delivery-delay scenarios without a recorded original arrival', async () => {
    const f = aiFixture(); const r = await request(f.app).post(`${path}/simulations/run`).set('Authorization', authHeader()).send({ scenario: { id: 'SC-1', name: 'delay', type: 'DELIVERY_DELAY', modifications: [{ type: 'DELIVERY_DELAY', allocationId: 'AL-1', newExpectedArrivalAt: new Date(Date.now() + 3600000).toISOString() }] } });
    expect(r.status).toBe(422); expect(r.body.error.code).toBe('AI_MISSING_ARRIVAL_TIME'); expect(f.http).not.toHaveBeenCalled();
  });
});
describe('explicit recommendation conversion', () => {
  const post = (f: ReturnType<typeof aiFixture>, ref: { recommendationRef: string; proposalKey: string }, fields = {}) => request(f.app).post(`${path}/allocation/create-proposal`).set('Authorization', authHeader()).set('Idempotency-Key', ref.proposalKey).send({ recommendationRef: ref.recommendationRef, ...fields });
  it('creates only a proposal with no reservation, delivery or automatic approval', async () => {
    const f = aiFixture(), ref = await f.reference(), stock = f.get('Inventory', 'CC-ALLOCATION_BLANKET'), deliveries = f.all('NGO-DEMO-001', 'Delivery');
    const r = await post(f, ref); expect(r.status).toBe(201); expect(r.body.data).toMatchObject({ status: 'PROPOSED', recommendationSource: 'AI', quantity: 50 });
    expect(f.get('Inventory', 'CC-ALLOCATION_BLANKET')).toEqual(stock); expect(f.all('NGO-DEMO-001', 'Delivery')).toEqual(deliveries); expect(f.commit.mock.calls[0]![0].inventoryCheck?.version).toBe(stock!.version);
  });
  it('uses durable workflow idempotency for concurrent identical proposal requests', async () => {
    const f = aiFixture(), ref = await f.reference(); const responses = await Promise.all(Array.from({ length: 8 }, () => post(f, ref)));
    expect(responses.every(r => r.status === 201)).toBe(true); expect(new Set(responses.map(r => r.body.data.id)).size).toBe(1); expect(f.replays.size).toBe(1);
  });
  it.each(['shelter', 'inventory', 'centre', 'requirements', 'expired'])('rejects stale %s evidence', async change => {
    const f = aiFixture(), ref = await f.reference();
    if (change === 'shelter') f.set('Shelter', { ...f.get('Shelter', 'SH-ALLOCATION')!, version: 2 });
    if (change === 'inventory') f.set('Inventory', { ...f.get('Inventory', 'CC-ALLOCATION_BLANKET')!, version: 2, availableQuantity: 0, distributedQuantity: 100 });
    if (change === 'centre') f.set('CollectionCentre', { ...f.get('CollectionCentre', 'CC-ALLOCATION')!, version: 2 });
    if (change === 'requirements') f.set('Shelter', { ...f.get('Shelter', 'SH-ALLOCATION')!, requirementVersion: 2 });
    if (change === 'expired') { const actor = await f.actor(); const time = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 180000); try { await expect(f.ai.createProposal(actor, ref.recommendationRef, ref.proposalKey, { requestId: 'test' })).rejects.toHaveProperty('code', 'AI_STALE_RECOMMENDATION'); } finally { time.mockRestore(); } }
    else { const r = await post(f, ref); expect(r.status).toBe(409); expect(r.body.error.code).toBe('AI_STALE_RECOMMENDATION'); }
    expect(f.commit).not.toHaveBeenCalled();
  });
  it('rejects tampered signatures, quantities, missing keys and changed keys', async () => {
    const f = aiFixture(), ref = await f.reference();
    expect((await post(f, { ...ref, recommendationRef: `x${ref.recommendationRef}` })).status).toBe(400);
    expect((await post(f, ref, { quantity: 1 })).status).toBe(400);
    expect((await request(f.app).post(`${path}/allocation/create-proposal`).set('Authorization', authHeader()).send({ recommendationRef: ref.recommendationRef })).status).toBe(400);
    expect((await post(f, { ...ref, proposalKey: 'changed-key' })).status).toBe(400); expect(f.commit).not.toHaveBeenCalled();
  });
});
