import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/utils/app-error';
import { requestFingerprint } from '../src/services/donation-service';
import { dashboardQuerySchema } from '../src/validators/dashboard';
import { reportingPeriod, bucketKey, periodBuckets } from '../src/services/reporting-period';
import { metric } from '../src/services/impact-calculations';
import { DashboardDataLoader } from '../src/services/dashboard-data';
import { DashboardService } from '../src/services/dashboard-service';
import { createApp } from '../src/app';
import type { EntityType } from '../src/models/entities';
import { loadEnvironment } from '../src/config/env';
import { AIEngineClient } from '../src/integrations/ai/client';
import { aiExamples } from './helpers/ai';
import { authHeader } from './helpers/management';
import { jwt } from './helpers/auth';
import { dashboardFixture } from './helpers/dashboard';
const get = (f: ReturnType<typeof dashboardFixture>, path = '/dashboard', subject = 'cognito-admin') => request(f.app).get(`/api/v1${path}`).set('Authorization', authHeader(subject));

describe('role dashboards and authorization', () => {
  it('returns the admin dashboard and conservative, conserved inventory totals', async () => {
    const f = dashboardFixture(), r = await get(f); expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ role: 'NGO_ADMIN', summary: { shelters: { total: 5, active: 5, withShortages: 4, fulfilledKnownRequirements: 1 },
      inventory: { totals: { received: 1270, available: 1060, reserved: 80, inTransit: 60, distributed: 70 }, freelyAvailable: 1060 },
      volunteers: { total: 8, active: 8, available: 7, assigned: 1 }, allocations: { pendingApprovals: 0, approved: 1 }, deliveries: { pending: 1, delivered: 2 } } });
    expect(f.ai.risk).not.toHaveBeenCalled(); expect(f.ai.demand).not.toHaveBeenCalled(); expect(r.body.data.metadata.transactional).toBe(false); expect(r.body.data.metadata.isDemo).toBe(true); expect(r.headers['cache-control']).toBe('no-store');
    const t = r.body.data.summary.inventory.totals; expect(t.received).toBe(t.available + t.reserved + t.inTransit + t.distributed);
  });
  it('returns only assigned shelters and their work to managers', async () => {
    const f = dashboardFixture(), r = await get(f, '/dashboard', 'cognito-manager'); expect(r.status).toBe(200); expect(r.body.data.role).toBe('SHELTER_MANAGER');
    expect(r.body.data.records.items.map((s: { id: string }) => s.id)).toEqual(['SH-105']); expect(r.body.data.deliveries.totalCount).toBe(0);
    expect(JSON.stringify(r.body)).not.toMatch(/SH-101|DN-1|USR-V1|receivedQuantity|availableInventory|Fictional private donor/);
  });
  it('rejects unassigned or foreign shelter filters for managers', async () => {
    const f = dashboardFixture();
    for (const id of ['SH-101', 'FOREIGN']) { const r = await get(f, `/dashboard?shelterId=${id}`, 'cognito-manager'); expect(r.status).toBe(404); expect(r.body.error.code).toBe('RESOURCE_UNAVAILABLE'); }
    expect((await get(f, '/dashboard?shelterId=SH-105', 'cognito-manager')).status).toBe(200);
  });
  it('returns only personal donations and eligible centre previews to donors', async () => {
    const f = dashboardFixture(), r = await get(f, '/dashboard', 'cognito-donor'); expect(r.status).toBe(200);
    expect(r.body.data.records.items.map((d: { id: string }) => d.id)).toEqual(['DN-OWN']); expect(r.body.data.summary.counts).toMatchObject({ total: 1, pending: 1, received: 0 });
    expect(r.body.data.eligibleCentres.totalCount).toBe(3); expect(r.body.data.attribution).toBe('DONOR_TO_SHELTER_NOT_RECORDED');
    expect(JSON.stringify(r.body)).not.toMatch(/DN-2|donor@|Fictional private donor|SH-101|AL-1|VOL-1/);
    expect(f.reads.mock.calls.some(([, type]) => ['Inventory', 'Shelter', 'Volunteer', 'Delivery'].includes(type))).toBe(false);
  });
  it('returns only owned tasks, custody and permitted actions to volunteers', async () => {
    const f = dashboardFixture(), r = await get(f, '/dashboard', 'cognito-volunteer'); expect(r.status).toBe(200);
    expect(r.body.data.profile).toMatchObject({ id: 'VOL-1', availability: 'BUSY' }); expect(r.body.data.records.items.map((d: { deliveryId: string }) => d.deliveryId)).toEqual(['DL-2']);
    expect(r.body.data.records.items[0]).toMatchObject({ custodyStatus: 'WITH_VOLUNTEER', quantity: 60 }); expect(r.body.data.records.items[0].nextActions).toContain('REQUEST_COMPLETION_CONFIRMATION');
    expect(r.body.data.opportunities).toEqual([]); expect(JSON.stringify(r.body)).not.toMatch(/DN-1|VOL-2|DL-3|donor@/);
    expect((await get(f, '/dashboard?shelterId=SH-101', 'cognito-volunteer')).status).toBe(404);
  });
  it('shows claim opportunities only for a free available volunteer and preserves minimal projections', async () => {
    const f = dashboardFixture(); const v = f.get('Volunteer', 'VOL-1')!; f.set('Volunteer', { ...v, status: 'AVAILABLE' });
    f.set('Delivery', { ...f.get('Delivery', 'DL-2')!, volunteerId: 'VOL-2' });
    const r = await get(f, '/dashboard', 'cognito-volunteer'); expect(r.status).toBe(200); expect(r.body.data.opportunities.map((d: { deliveryId: string }) => d.deliveryId)).toContain('DL-1');
    expect(r.body.data.opportunities[0].nextActions).toContain('CLAIM'); expect(r.body.data.opportunities[0].pickup).toBeNull();
    f.assignments.set('USR-V1', 'OTHER'); expect((await get(f, '/dashboard', 'cognito-volunteer')).body.data.opportunities).toEqual([]);
  });
  it('keeps the volunteer dashboard usable when an old completed delivery references an archived centre', async () => {
    const f = dashboardFixture(); f.set('Delivery', { ...f.get('Delivery', 'DL-2')!, volunteerId: 'VOL-2' }); f.set('Delivery', { ...f.get('Delivery', 'DL-3')!, volunteerId: 'VOL-1' });
    f.set('Volunteer', { ...f.get('Volunteer', 'VOL-1')!, status: 'AVAILABLE' }); f.set('CollectionCentre', { ...f.get('CollectionCentre', 'CC-3')!, deletedAt: new Date().toISOString() });
    const r = await get(f, '/dashboard', 'cognito-volunteer'); expect(r.status).toBe(200); expect(r.body.data.metadata.dataCompleteness).toBe('PARTIAL'); expect(r.body.data.records.items).toEqual([]);
    expect(r.body.data.opportunities.some((d: { deliveryId: string }) => d.deliveryId === 'DL-1')).toBe(true);
  });
  it('requires authentication and rejects client-supplied roles or tenant IDs', async () => {
    const f = dashboardFixture(); expect((await request(f.app).get('/api/v1/dashboard')).status).toBe(401);
    for (const query of ['role=NGO_ADMIN', 'organizationId=FOREIGN', 'userId=USR-ADMIN']) expect((await get(f, `/dashboard?${query}`, 'cognito-donor')).status).toBe(400);
  });
  it.each(['cognito-manager', 'cognito-volunteer', 'cognito-donor'])('rejects organization analytics for %s', async subject => {
    const f = dashboardFixture(); for (const section of ['overview', 'inventory', 'donations', 'deliveries', 'shelters', 'impact', 'trends']) expect((await get(f, `/analytics/${section}`, subject)).status).toBe(403);
    expect(f.reads).not.toHaveBeenCalled();
  });
  it('does not grant access when a JWT claims an elevated role', async () => {
    const f = dashboardFixture(); const token = jwt({ sub: 'cognito-donor', 'custom:role': 'NGO_ADMIN', 'custom:organizationId': 'OTHER' });
    const r = await request(f.app).get('/api/v1/analytics/overview').set('Authorization', `Bearer ${token}`); expect(r.status).toBe(403);
  });
  it('rejects unsupported attribution filters without leaking foreign records', async () => {
    const f = dashboardFixture(); expect((await get(f, '/analytics/inventory?shelterId=SH-101')).status).toBe(400);
    expect((await get(f, '/analytics/inventory?collectionCentreId=FOREIGN')).status).toBe(404);
    expect((await get(f, '/dashboard?shelterId=SH-101', 'cognito-donor')).status).toBe(403);
  });
  it('keeps all dashboard and reporting requests read-only, including concurrent requests', async () => {
    const f = dashboardFixture(), before = requestFingerprint([...f.data]);
    const responses = await Promise.all(Array.from({ length: 6 }, () => get(f))); expect(responses.every(r => r.status === 200)).toBe(true);
    expect(requestFingerprint([...f.data])).toBe(before); expect(f.commit).not.toHaveBeenCalled();
  });
});

describe('analytics formulas and current accounting', () => {
  it('calculates physical fulfilment, incoming exactly once and outstanding demand', async () => {
    const f = dashboardFixture(), r = await get(f, '/analytics/impact?resourceType=BLANKET'); expect(r.status).toBe(200);
    const b = r.body.data.result.resources[0]; expect(b).toMatchObject({ required: 540, fulfilled: 70, physicalShortage: 470, confirmedIncoming: 140, outstandingDemand: 330 });
    expect(b.fulfilment.value).toBe(12.96); expect(b.shelterCoverage).toMatchObject({ value: 0, denominator: 4 });
    expect(r.body.data.result.distributed.totals.distributed).toBe(70); expect(r.body.data.result.deliverySuccessRate).toMatchObject({ value: 100, denominator: 2 });
  });
  it('does not treat pending pledges or reservations as freely available inventory', async () => {
    const f = dashboardFixture(), r = await get(f, '/analytics/inventory?resourceType=BLANKET'); expect(r.status).toBe(200);
    expect(r.body.data.result.totals).toMatchObject({ received: 820, available: 610, reserved: 80, inTransit: 60, distributed: 70 }); expect(r.body.data.result.freelyAvailable).toBe(610);
    expect(r.body.data.result.byResource[0].distributionRate.value).toBe(8.54);
  });
  it('keeps frozen/inactive stock in conserved book totals but excludes it from usable supply', async () => {
    const f = dashboardFixture(); f.set('Inventory', { ...f.get('Inventory', 'CC-1_BLANKET')!, status: 'FROZEN' });
    const r = await get(f, '/analytics/inventory?resourceType=BLANKET'); expect(r.body.data.result.totals.available).toBe(610); expect(r.body.data.result.freelyAvailable).toBe(220);
  });
  it('does not combine mixed resource units into a percentage or infer OTHER compatibility', async () => {
    const f = dashboardFixture(), r = await get(f, '/analytics/impact'); expect(r.status).toBe(200);
    expect(r.body.data.result.resources).toHaveLength(6); const other = r.body.data.result.resources.find((r: { resourceType: string }) => r.resourceType === 'OTHER');
    expect(other.fulfilment.value).toBeNull(); expect(other.fulfilment.reason).toBe('OTHER_UNIT_COMPATIBILITY_UNKNOWN');
    expect(r.body.data.result.distributed.byResource.find((r: { resourceType: string }) => r.resourceType === 'OTHER').distributionRate.value).toBeNull();
    expect(r.body.data.result.resources.find((r: { resourceType: string }) => r.resourceType === 'JACKET').fulfilment.reason).toBe('MISSING_RESOURCE_REQUIREMENTS');
  });
  it('uses capped fulfilment and excludes zero-demand shelters from coverage', async () => {
    const f = dashboardFixture(), source = f.get('Shelter', 'SH-101')!;
    f.set('Shelter', { ...source, received: 999, needed: 180 }); const r = await get(f, '/analytics/impact?resourceType=BLANKET');
    expect(r.body.data.result.resources[0].fulfilled).toBe(250); expect(r.body.data.result.resources[0].fulfilment.value).toBeLessThanOrEqual(100); expect(r.body.data.result.resources[0].shelterCoverage.denominator).toBe(4);
  });
  it('treats returned deliveries as unsuccessful terminal outcomes and keeps FAILED outside the denominator', async () => {
    const f = dashboardFixture(), base = f.get('Delivery', 'DL-1')!;
    f.set('Delivery', { ...base, id: 'DL-RETURNED', status: 'RETURNED' }); f.set('Delivery', { ...base, id: 'DL-FAILED', status: 'FAILED' }); f.set('Delivery', { ...base, id: 'DL-CANCELLED', status: 'CANCELLED' });
    const r = await get(f, '/analytics/deliveries'); expect(r.status).toBe(200); expect(r.body.data.result.successRate).toMatchObject({ value: 66.67, numerator: 2, denominator: 3 });
  });
  it('returns unavailable duration for missing legacy timestamps and uses reliable pickup/completion pairs', async () => {
    const f = dashboardFixture(); expect((await get(f, '/analytics/deliveries')).body.data.result.averageDuration.value).toBeNull();
    for (const id of ['DL-3', 'DL-4']) f.set('Delivery', { ...f.get('Delivery', id)!, pickedUpAt: '2026-12-01T00:00:00.000Z', deliveredAt: '2026-12-01T02:00:00.000Z' });
    expect((await get(f, '/analytics/deliveries?startDate=2026-12-01&endDate=2026-12-02')).body.data.result.averageDuration).toMatchObject({ value: 7200000, denominator: 2 });
  });
  it('defines the receipt rate over non-cancelled current donation records', async () => {
    const f = dashboardFixture(), base = f.get('Donation', 'DN-1')!; f.set('Donation', { ...base, id: 'DN-CANCELLED', status: 'CANCELLED' });
    const r = await get(f, '/analytics/impact'); expect(r.body.data.result.donationReceiptRate).toMatchObject({ numerator: 10, denominator: 11, value: 90.91 });
  });
  it('returns current zeros and null percentages for empty organizations', async () => {
    const f = dashboardFixture(); for (const key of [...f.data.keys()]) if (!key.includes(':User:') && !key.includes(':Organization:')) f.data.delete(key);
    const r = await get(f); expect(r.status).toBe(200); expect(r.body.data.summary.inventory.totals.received).toBe(0);
    expect(r.body.data.summary.impact.resources[0].fulfilment).toMatchObject({ value: null, reason: 'ZERO_DENOMINATOR' }); expect(JSON.stringify(r.body)).not.toMatch(/NaN|Infinity/);
  });
  it('returns matching resource and centre buckets without double counting', async () => {
    const f = dashboardFixture(), r = await get(f, '/analytics/inventory?resourceType=BLANKET&collectionCentreId=CC-1'); expect(r.status).toBe(200);
    expect(r.body.data.result.totals).toEqual({ received: 500, available: 390, reserved: 80, inTransit: 0, distributed: 30 }); expect(r.body.data.result.buckets).toHaveLength(1);
  });
});

describe('trends, dates and pagination', () => {
  it('does not fabricate receipt/completion dates from legacy record creation timestamps', async () => {
    const f = dashboardFixture(), r = await get(f, '/analytics/trends?startDate=2026-12-01&endDate=2026-12-02'); expect(r.status).toBe(200);
    const receipts = r.body.data.charts.find((c: { id: string }) => c.id === 'donations-received'); expect(receipts.completeness).toBe('PARTIAL'); expect(receipts.series[0].values.every((v: unknown) => v === null)).toBe(true);
    expect(r.body.data.result.historicalInventory.reason).toBe('HISTORICAL_INVENTORY_SNAPSHOTS_NOT_RECORDED');
    const creation = r.body.data.charts.find((c: { id: string }) => c.id === 'donations-created'); expect(creation.series[0].values.reduce((a: number, b: number) => a + b, 0)).toBe(11);
  });
  it('deduplicates ledger/history copies of a delivery completion rather than adding quantities twice', async () => {
    const f = dashboardFixture(), d = f.get('Delivery', 'DL-3')!, timestamp = '2026-12-01T01:00:00.000Z';
    f.set('Delivery', { ...d, deliveredAt: timestamp }); f.set('Delivery', { ...f.get('Delivery', 'DL-4')!, deliveredAt: timestamp });
    f.movements.push({ movementId: 'MOVE-1', organizationId: d.organizationId, centreId: d.collectionCentreId, resourceType: 'BLANKET', movementType: 'DELIVERED', quantity: 40, allocationId: d.allocationId, deliveryId: d.id, actorId: 'USR-ADMIN', timestamp, correlationId: 'test' }); f.movements.push({ ...f.movements[0]! });
    f.history.push({ eventId: 'EV-1', organizationId: d.organizationId, deliveryId: d.id, allocationId: d.allocationId, shelterId: d.shelterId, event: 'DELIVERY_COMPLETED', actorId: 'USR-ADMIN', fromStatus: 'IN_TRANSIT', toStatus: 'DELIVERED', destinationRevision: 1, timestamp, correlationId: 'test' });
    const r = await get(f, '/analytics/trends?startDate=2026-12-01&endDate=2026-12-02'); const chart = r.body.data.charts.find((c: { id: string }) => c.id === 'resources-distributed'); expect(chart.series[0].values.reduce((a: number, b: number) => a + b, 0)).toBe(70);
  });
  it.each(['startDate=2026-12-02&endDate=2026-12-01', 'startDate=2026-01-01', 'startDate=2024-01-01&endDate=2026-12-01', 'startDate=2026-02-30&endDate=2026-03-01', 'groupBy=hour', 'timeZone=UTC', 'period=30d&startDate=2026-12-01&endDate=2026-12-02'])('rejects invalid report input %s', async query => {
    expect((await get(dashboardFixture(), `/analytics/trends?${query}`)).status).toBe(400);
  });
  it('uses Kolkata midnight, Monday week boundaries and calendar month grouping', () => {
    const q = dashboardQuerySchema.parse({ startDate: '2026-12-01', endDate: '2026-12-01', groupBy: 'day' });
    const p = reportingPeriod(q, Date.parse('2026-12-18T00:00:00Z')); expect(p).toMatchObject({ start: '2026-11-30T18:30:00.000Z', endExclusive: '2026-12-01T18:30:00.000Z' }); expect(periodBuckets(p)).toEqual(['2026-12-01']);
    expect(bucketKey('2026-11-30T18:29:59Z', 'month')).toBe('2026-11'); expect(bucketKey('2026-11-30T18:30:00Z', 'month')).toBe('2026-12'); expect(bucketKey('2026-12-06T19:00:00Z', 'week')).toBe('2026-12-07');
  });
  it('paginates deterministically and binds cursors to role, user, resource filters and record versions', async () => {
    const f = dashboardFixture(), first = await get(f, '/dashboard?limit=2'); expect(first.status).toBe(200); const cursor = first.body.data.records.nextCursor; expect(cursor).toBeTruthy();
    const second = await get(f, `/dashboard?limit=2&cursor=${cursor}`); expect(second.status).toBe(200); expect(second.body.data.records.items.map((s: { id: string }) => s.id)).toEqual(['SH-103', 'SH-104']);
    expect((await get(f, `/dashboard?limit=2&cursor=${cursor}`, 'cognito-manager')).status).toBe(400);
    expect((await get(f, `/dashboard?limit=2&resourceType=BLANKET&cursor=${cursor}`)).status).toBe(400);
    f.set('Shelter', { ...f.get('Shelter', 'SH-101')!, version: 2 }); expect((await get(f, `/dashboard?limit=2&cursor=${cursor}`)).status).toBe(409);
  });
  it('follows internal database pagination over more than 100 records', async () => {
    const f = dashboardFixture(), base = f.get('Donation', 'DN-1')!;
    for (let i = 0; i < 105; i++) f.set('Donation', { ...base, id: `DN-PAGE-${i}`, status: 'PENDING' });
    const r = await get(f, '/analytics/donations'); expect(r.status).toBe(200); expect(r.body.data.result.counts.total).toBe(116); expect(f.reads.mock.calls.filter(([, t]) => t === 'Donation').length).toBeGreaterThan(1);
  });
});

describe('smart alerts, activity and AI resilience', () => {
  it('generates stable, deduplicated low/out-of-stock and unmet-requirement alerts', async () => {
    const f = dashboardFixture(); const first = await get(f, '/alerts?limit=100'), second = await get(f, '/alerts?limit=100'); expect(first.status).toBe(200);
    const items = first.body.data.items; expect(items.some((a: { category: string }) => a.category === 'OUT_OF_STOCK')).toBe(true); expect(items.some((a: { category: string }) => a.category === 'UNFULFILLED_REQUIREMENTS')).toBe(true);
    expect(new Set(items.map((a: { id: string }) => a.id)).size).toBe(items.length); expect(items.map((a: { id: string }) => a.id)).toEqual(second.body.data.items.map((a: { id: string }) => a.id)); expect(items[0].occurredAt).toBeNull();
  });
  it('supports alert filtering, summary and stable pagination', async () => {
    const f = dashboardFixture(), r = await get(f, '/alerts?severity=HIGH&category=OUT_OF_STOCK&limit=2'); expect(r.status).toBe(200);
    expect(r.body.data.items.every((a: { severity: string; category: string }) => a.severity === 'HIGH' && a.category === 'OUT_OF_STOCK')).toBe(true);
    const second = await get(f, `/alerts?severity=HIGH&category=OUT_OF_STOCK&limit=2&cursor=${r.body.data.nextCursor}`); expect(second.status).toBe(200);
    expect((await get(f, '/alerts/summary?severity=HIGH&category=OUT_OF_STOCK')).body.data.summary.total).toBe(r.body.data.totalCount);
  });
  it('uses existing configured thresholds for positive low-stock alerts and valid inventory action links', async () => {
    const f = dashboardFixture(), stock = f.get('Inventory', 'CC-1_BLANKET')!; f.set('Inventory', { ...stock, availableQuantity: 5, distributedQuantity: 415 });
    const r = await get(f, '/alerts?category=LOW_INVENTORY'); expect(r.status).toBe(200); expect(r.body.data.items).toHaveLength(1); expect(r.body.data.items[0].nextAction.href).toBe('/api/v1/inventory?collectionCentreId=CC-1&resourceType=BLANKET'); expect(r.body.data.items[0].occurredAt).toBeNull();
  });
  it('detects allocation review and failed/returned deliveries without changing custody', async () => {
    const f = dashboardFixture(); f.set('Shelter', { ...f.get('Shelter', 'SH-101')!, needed: 20 }); const d = f.get('Delivery', 'DL-2')!; f.set('Delivery', { ...d, status: 'FAILED' }); f.set('Delivery', { ...d, id: 'DL-RETURNED', status: 'RETURNED', allocationId: 'NONE' });
    const r = await get(f, '/alerts?limit=100'); expect(r.status).toBe(200); const cats = r.body.data.items.map((a: { category: string }) => a.category); expect(cats).toContain('ALLOCATION_REVIEW_REQUIRED'); expect(cats).toContain('FAILED_DELIVERY'); expect(cats).toContain('RETURNED_DELIVERY'); expect(f.get('Delivery', 'DL-2')!.status).toBe('FAILED');
  });
  it('exposes critical AI risk only from an explicit AI request, preserving Unknown for unavailable scores', async () => {
    const f = dashboardFixture(), plain = await get(f, '/alerts'); expect(plain.status).toBe(200); expect(f.ai.risk).not.toHaveBeenCalled();
    const r = await get(f, '/dashboard/ai'); expect(r.status).toBe(200); expect(r.body.data.result.riskDistribution.Critical).toBe(1); expect(r.body.data.result.priorityRanking[0].shelterId).toBe('SH-101'); expect(r.body.data.alerts.some((a: { category: string }) => a.category === 'CRITICAL_SHELTER_RISK')).toBe(true);
    expect(f.ai.risk).toHaveBeenCalledTimes(1); expect(f.ai.demand).toHaveBeenCalledTimes(1);
  });
  it('preserves operational dashboards during outages and sanitizes AI failures', async () => {
    const f = dashboardFixture(); f.unavailable(); expect((await get(f)).status).toBe(200);
    const r = await get(f, '/dashboard/ai'); expect(r.status).toBe(200); expect(r.body.data.result).toMatchObject({ availability: 'UNAVAILABLE', riskDistribution: { Unknown: 5, Low: 0 } }); expect(JSON.stringify(r.body)).not.toMatch(/private-service|secret|127\.0\.0\.1/);
    expect((await get(f, '/alerts?includeAI=true')).body.data.items.some((a: { category: string }) => a.category === 'AI_ENGINE_UNAVAILABLE')).toBe(true);
  });
  it('returns disabled AI without invoking any downstream calculation', async () => {
    const f = dashboardFixture({ AI_ENGINE_ENABLED: 'false' }), r = await get(f, '/dashboard/ai'); expect(r.status).toBe(200); expect(r.body.data.result.availability).toBe('DISABLED'); expect(f.ai.risk).not.toHaveBeenCalled(); expect(f.ai.demand).not.toHaveBeenCalled();
  });
  it('keeps demand results during a partial AI ranking failure and never fabricates rankings', async () => {
    const f = dashboardFixture(); f.ai.risk.mockRejectedValue(new AppError(503, 'AI_UNAVAILABLE', 'private'));
    const r = await get(f, '/dashboard/ai'); expect(r.status).toBe(200); expect(r.body.data.result.availability).toBe('PARTIAL'); expect(r.body.data.result.priorityRanking).toEqual([]); expect(r.body.data.result.demands).toHaveLength(5);
  });
  it('labels stale weather and provisional assessments without claiming a healthy engine is unavailable', async () => {
    const f = dashboardFixture(), original = f.ai.risk.getMockImplementation()!;
    f.ai.risk.mockImplementation(async (...args) => {
      const result = await original(...args); if ('ranked' in result.result) for (const r of result.result.ranked) { r.assessment.provisional = true; if (r.assessment.weather) r.assessment.weather.isStale = true; }
      return result;
    });
    const r = await get(f, '/dashboard/ai'); expect(r.status).toBe(200); expect(r.body.data.result.availability).toBe('PARTIAL'); expect(r.body.data.result.failures).toEqual([]);
    expect(r.body.data.alerts.some((a: { category: string; freshness: string }) => a.category === 'STALE_WEATHER' && a.freshness === 'STALE')).toBe(true);
    expect(r.body.data.alerts.some((a: { category: string }) => a.category === 'AI_ENGINE_UNAVAILABLE')).toBe(false);
  });
  it('paginates explicit AI alerts when unchanged conditions receive new assessment timestamps', async () => {
    const f = dashboardFixture(), r = await get(f, '/alerts?includeAI=true&limit=2'); expect(r.status).toBe(200); expect(r.body.data.nextCursor).toBeTruthy();
    const next = await get(f, `/alerts?includeAI=true&limit=2&cursor=${r.body.data.nextCursor}`); expect(next.status).toBe(200);
  });
  it('returns explicit missing-data failures without making the operational dashboard dependent on AI', async () => {
    const f = dashboardFixture(); f.ai.risk.mockRejectedValue(new AppError(422, 'AI_INSUFFICIENT_DATA', 'missing coordinates')); f.ai.demand.mockRejectedValue(new AppError(422, 'AI_INSUFFICIENT_DATA', 'missing coordinates'));
    const r = await get(f, '/dashboard/ai'); expect(r.body.data.result.failures[0].code).toBe('AI_INSUFFICIENT_DATA'); expect((await get(f)).status).toBe(200);
  });
  it('enforces manager assignment for AI and rejects volunteer/donor AI escalation', async () => {
    const f = dashboardFixture(); const r = await get(f, '/dashboard/ai', 'cognito-manager'); expect(r.status).toBe(200); expect(r.body.data.result.risks.map((r: { shelterId: string }) => r.shelterId)).toEqual(['SH-105']); expect(f.ai.risk).not.toHaveBeenCalled();
    expect((await get(f, '/dashboard/ai?shelterId=SH-101', 'cognito-manager')).status).toBe(404);
    for (const subject of ['cognito-volunteer', 'cognito-donor']) { expect((await get(f, '/dashboard/ai', subject)).status).toBe(403); expect((await get(f, '/alerts?includeAI=true', subject)).status).toBe(403); }
  });
  it('uses only real whitelisted activity events and removes private audit fields', async () => {
    const f = dashboardFixture(), a = f.get('AuditLog', 'AUDIT-DEMO-001')!;
    f.set('AuditLog', { ...a, id: 'AUDIT-PUBLIC', action: 'DONATION_CREATED', targetType: 'Donation', targetId: 'DN-OWN' });
    f.set('AuditLog', { ...a, id: 'AUDIT-SECRET', action: 'AUTH_SECRET_TOKEN', targetType: 'Donation', targetId: 'DN-OWN' });
    const r = await get(f, '/dashboard/activity', 'cognito-donor'); expect(r.status).toBe(200); expect(r.body.data.items).toHaveLength(1); expect(r.body.data.items[0].action).toBe('DONATION_CREATED'); expect(JSON.stringify(r.body)).not.toMatch(/actorUserId|correlationId|AUTH_SECRET|PK|donor@|Fictional private donor/);
  });
  it('sorts activity timestamps chronologically even when ISO fractional-second precision differs', async () => {
    const f = dashboardFixture(), a = f.get('AuditLog', 'AUDIT-DEMO-001')!;
    for (const [id, timestamp] of [['AUDIT-ZERO', '2026-12-01T01:00:00Z'], ['AUDIT-LATER', '2026-12-01T01:00:00.100Z']]) f.set('AuditLog', { ...a, id: id!, action: 'SHELTER_UPDATED', targetType: 'Shelter', targetId: 'SH-105', createdAt: timestamp!, updatedAt: timestamp! });
    const r = await get(f, '/dashboard/activity?startDate=2026-12-01&endDate=2026-12-01'); expect(r.status).toBe(200); expect(r.body.data.items[0].occurredAt).toBe('2026-12-01T01:00:00.100Z');
  });
  it('enforces read budgets and configured request rate limits', async () => {
    const f = dashboardFixture({ DASHBOARD_RATE_LIMIT_PER_MINUTE: '1' }); expect((await get(f)).status).toBe(200); expect((await get(f)).status).toBe(429);
    const small = dashboardFixture({ DASHBOARD_MAX_RECORDS: '100' }), base = small.get('Donation', 'DN-1')!; for (let i = 0; i < 110; i++) small.set('Donation', { ...base, id: `DN-LIMIT-${i}` }); expect((await get(small)).body.error.code).toBe('DASHBOARD_DATA_LIMIT');
  });
  it('handles zero denominators without NaN or invented percentages', () => {
    expect(metric(0, 0, 'test')).toMatchObject({ value: null, reason: 'ZERO_DENOMINATOR' }); expect(metric(null, null, 'test')).toHaveProperty('value', null);
  });
  it('validates reporting budgets, deadlines, concurrency, rates and weather thresholds', () => {
    for (const [key, value] of [['DASHBOARD_MAX_RECORDS', '0'], ['DASHBOARD_TIMEOUT_MS', '30001'], ['DASHBOARD_AI_TIMEOUT_MS', '0'],
      ['DASHBOARD_MAX_CONCURRENCY', '26'], ['DASHBOARD_RATE_LIMIT_PER_MINUTE', '601'], ['DASHBOARD_COLD_WARNING_C', '100']]) expect(() => loadEnvironment({ [key!]: value! })).toThrow(`Invalid environment configuration: ${key}`);
  });
});

describe('bounded report database reads', () => {
  it('shares AI transport admission across concurrent requests instead of creating a new limit per snapshot', async () => {
    const f = dashboardFixture(), config = { ...f.config, AI_ENGINE_MAX_CONCURRENCY: 1 };
    const http = vi.fn<typeof fetch>(async (_url, options) => {
      await new Promise(resolve => setTimeout(resolve, 80)); const input = JSON.parse(String(options!.body));
      return Response.json({ success: true, message: 'Mocked demand transport', data: { estimatedCount: input.shelters.length, incompleteCount: 0, partial: false,
        results: input.shelters.map((s: { id: string; organizationId: string }) => ({ ...structuredClone(aiExamples.demand), shelterId: s.id, organizationId: s.organizationId,
          riskContext: { ...structuredClone(aiExamples.risk), shelterId: s.id, organizationId: s.organizationId } })) } });
    });
    const service = new DashboardService(config, { loader: f.loader, client: new AIEngineClient(config, http) }), app = createApp(config, f.logger, f.serviceAuth, undefined, undefined, undefined, undefined, undefined, service);
    const responses = await Promise.all(Array.from({ length: 2 }, () => request(app).get('/api/v1/dashboard/ai').set('Authorization', authHeader())));
    expect(responses.map(r => r.status)).toEqual([200, 200]); expect(http).toHaveBeenCalledTimes(1);
    expect(responses.some(r => r.body.data.result.failures.some((e: { code: string }) => e.code === 'AI_BUSY'))).toBe(true);
  });
  it('limits concurrent partition reads to three', async () => {
    const f = dashboardFixture(); let active = 0, peak = 0;
    const loader = new DashboardDataLoader(f.config, org => { const source = f.factory(org); return { ...source, repo<K extends EntityType>(type: K) {
      const repository = source.repo(type); return { ...repository, list: async options => { active++; peak = Math.max(active, peak); try { await new Promise(resolve => setTimeout(resolve, 5)); return await repository.list(options); } finally { active--; } } };
    } }; });
    await loader.load(await f.actor(), false); expect(peak).toBe(3); expect(active).toBe(0);
  });
  it('cancels and drains sibling reads after one partition fails', async () => {
    const f = dashboardFixture(); let running = 0;
    const loader = new DashboardDataLoader(f.config, (org, signal) => { const source = f.factory(org); return { ...source, repo<K extends EntityType>(type: K) {
      const repository = source.repo(type); return { ...repository, list: async () => {
        if (type === 'Shelter') { await new Promise(resolve => setTimeout(resolve, 5)); throw new AppError(422, 'TEST_INVALID_DATA', 'Missing fields'); }
        running++; try { await new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })); return { items: [] }; } finally { running--; }
      } };
    } }; });
    await expect(loader.load(await f.actor(), false)).rejects.toHaveProperty('code', 'TEST_INVALID_DATA'); expect(running).toBe(0);
  });
  it('aborts database reads on the HTTP reporting deadline with a sanitized timeout', async () => {
    const f = dashboardFixture({ DASHBOARD_TIMEOUT_MS: '100' });
    const loader = new DashboardDataLoader(f.config, (org, signal) => { const source = f.factory(org); return { ...source, repo<K extends EntityType>(type: K) {
      return { ...source.repo(type), list: async () => { await new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(new Error('private DB address')), { once: true })); return { items: [] }; } };
    } }; });
    const service = new DashboardService(f.config, { loader }), app = createApp(f.config, f.logger, f.serviceAuth, undefined, undefined, undefined, undefined, undefined, service);
    const r = await request(app).get('/api/v1/dashboard').set('Authorization', authHeader()); expect(r.status).toBe(504); expect(r.body.error.code).toBe('DASHBOARD_TIMEOUT'); expect(JSON.stringify(r.body)).not.toContain('private DB address');
  });
});
