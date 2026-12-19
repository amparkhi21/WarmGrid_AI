import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { allocationFixture, allocationBody } from './helpers/allocations';
import { authHeader } from './helpers/management';
import { allocationQuerySchema, approveAllocationSchema, createAllocationSchema, decideAllocationSchema } from '../src/validators/allocations';
import { allocationReviews } from '../src/services/allocation-calculations';
import { inventoryMovementSchema } from '../src/models/inventory-movement';
import { toFrontendAllocation, toFrontendDelivery } from '../src/integrations/frontend-dto';
import { DEMO_ORGANIZATION_ID as org } from '../src/database/demo-data';

const path = '/api/v1/allocations', admin = () => authHeader();
type Fixture = ReturnType<typeof allocationFixture>;
const post = (f: Fixture, url: string, body: object, key?: string) => {
  const q = request(f.app).post(url).set('Authorization', admin()); return (key ? q.set('Idempotency-Key', key) : q).send(body);
};
async function proposal(f: Fixture, fields: Record<string, unknown> = {}) {
  const response = await post(f, path, allocationBody(fields)); expect(response.status).toBe(201); return response.body.data;
}
const approve = (f: Fixture, id: string, body: object = { version: 1, requirementVersion: 1 }, key?: string) => post(f, `${path}/${id}/approve`, body, key);
describe('allocation schemas and movement compatibility', () => {
  it.each([0, -1, 0.5, 1_000_001, Number.MAX_SAFE_INTEGER + 1, '50', null])('rejects invalid quantity %j', (quantity) => expect(createAllocationSchema.safeParse(allocationBody({ quantity })).success).toBe(false));
  it.each([{ organizationId: 'OTHER' }, { status: 'APPROVED' }, { recommendationSource: 'AI' }, { createdBy: 'OTHER' }, { approvedBy: 'OTHER' },
    { inventoryVersion: 99 }, { requirementVersion: 99 }, { availableQuantity: 100 }, { resourceType: 'FOOD' }, { priorityScore: -1 }, { priorityScore: 101 },
    { explanation: 'a'.repeat(2001) }, { shelterId: '../BAD' }])('rejects invalid or privileged proposal fields %j', (fields) => expect(createAllocationSchema.safeParse(allocationBody(fields)).success).toBe(false));
  it.each([{ version: 0, requirementVersion: 1 }, { version: 1 }, { version: 1, requirementVersion: 0 }, { version: 1, requirementVersion: 1, acknowledgeRequirementChange: 'true' }])('validates approval revision contract %j', (body) => expect(approveAllocationSchema.safeParse(body).success).toBe(false));
  it.each([{ version: 1 }, { version: 0, reason: 'reviewed' }, { version: 1, reason: '  ' }, { version: 1, reason: 'x'.repeat(1001) }])('requires valid cancellation/rejection reason and version %j', (body) => expect(decideAllocationSchema.safeParse(body).success).toBe(false));
  it.each([{ limit: 0 }, { limit: 101 }, { status: 'BOGUS' }, { organizationId: 'OTHER' }, { from: 'today' }, { from: '2026-12-20T00:00:00Z', to: '2026-12-01T00:00:00Z' }])('rejects invalid query %j', (q) => expect(allocationQuerySchema.safeParse(q).success).toBe(false));
  it('requires allocation reference for reservation movements and retains donation movement compatibility', () => {
    const base = { movementId: 'MOVE', organizationId: org, centreId: 'CC-1', resourceType: 'BLANKET', quantity: 5, actorId: 'USR-ADMIN', timestamp: new Date().toISOString(), correlationId: 'movement' };
    expect(inventoryMovementSchema.safeParse({ ...base, movementType: 'STOCK_RESERVED' }).success).toBe(false);
    expect(inventoryMovementSchema.safeParse({ ...base, movementType: 'STOCK_RESERVED', allocationId: 'AL-1' }).success).toBe(true);
    expect(inventoryMovementSchema.safeParse({ ...base, movementType: 'DONATION_RECEIVED', donationId: 'DN-1' }).success).toBe(true);
  });
});
describe('authenticated allocation HTTP workflows', () => {
  it('creates a server-owned manual proposal without reserving inventory', async () => {
    const f = allocationFixture(), before = f.all(org, 'Inventory'), d = await proposal(f);
    expect(d).toMatchObject({ status: 'PROPOSED', recommendationSource: 'MANUAL', createdBy: 'USR-ADMIN', requirementVersion: 1, inventoryVersion: 1, version: 1, quantity: 50 });
    expect(d.allocationId).toBe(d.id); expect(d.centreId).toBe('CC-ALLOCATION'); expect(d.shelter.id).toBe('SH-ALLOCATION');
    expect(f.all(org, 'Inventory')).toEqual(before); expect(f.movements).toHaveLength(0);
    expect(f.all(org, 'AuditLog').filter((a) => a.targetId === d.id).map((a) => a.action)).toEqual(['ALLOCATION_CREATED']);
    expect((await request(f.app).get(`${path}/${d.id}/validate`).set('Authorization', admin())).body.data).toMatchObject({ eligibleForApproval: true, netUnmetDemand: 100, availableInventoryQuantity: 100 });
  });
  it('reserves stock, creates one pending delivery, movement and three audits on approval', async () => {
    const f = allocationFixture(), d = await proposal(f), response = await approve(f, d.id);
    expect(response.status).toBe(200); expect(response.body.data).toMatchObject({ status: 'APPROVED', approvedBy: 'USR-ADMIN', version: 2 });
    expect(f.get('Inventory', 'CC-ALLOCATION_BLANKET')).toMatchObject({ availableQuantity: 50, reservedQuantity: 50, receivedQuantity: 100, version: 2 });
    const deliveries = f.all(org, 'Delivery').filter((row) => row.allocationId === d.id);
    expect(deliveries).toHaveLength(1); expect(deliveries[0]).toMatchObject({ id: `DL-${d.id}`, status: 'PENDING', quantity: 50 });
    expect(deliveries[0]!.volunteerId).toBeUndefined(); expect(f.movements).toHaveLength(1);
    expect(f.movements[0]).toMatchObject({ allocationId: d.id, movementType: 'STOCK_RESERVED', quantity: 50 });
    expect(f.all(org, 'AuditLog').filter((a) => [d.id, `DL-${d.id}`, 'CC-ALLOCATION_BLANKET'].includes(a.targetId)).map((a) => a.action).sort())
      .toEqual(['ALLOCATION_APPROVED', 'ALLOCATION_CREATED', 'DELIVERY_CREATED', 'STOCK_RESERVED']);
    expect((await request(f.app).get('/api/v1/shelters/SH-ALLOCATION/shortages').set('Authorization', admin())).body.data.resources[0]).toMatchObject({ confirmedIncomingQuantity: 50, netUnmetDemand: 50 });
  });
  it('replays exact successful create/approve/cancel results and rejects changed payloads', async () => {
    const f = allocationFixture(), body = allocationBody(), first = await post(f, path, body, 'create');
    const id = first.body.data.id;
    const approved = await approve(f, id, { version: 1, requirementVersion: 1 }, 'approve');
    expect((await post(f, path, body, 'create')).body).toEqual(first.body);
    expect((await approve(f, id, { version: 1, requirementVersion: 1 }, 'approve')).body).toEqual(approved.body);
    expect((await post(f, path, { ...body, quantity: 51 }, 'create')).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    const cancelBody = { version: 2, reason: 'Demand changed' }, cancelled = await post(f, `${path}/${id}/cancel`, cancelBody, 'cancel');
    expect(cancelled.status).toBe(200);
    expect((await post(f, `${path}/${id}/cancel`, cancelBody, 'cancel')).body).toEqual(cancelled.body);
    expect((await post(f, `${path}/${id}/cancel`, { ...cancelBody, reason: 'Different' }, 'cancel')).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    expect(f.get('Inventory', 'CC-ALLOCATION_BLANKET')).toMatchObject({ availableQuantity: 100, reservedQuantity: 0, receivedQuantity: 100 });
    expect(f.get('Delivery', `DL-${id}`)!.status).toBe('CANCELLED'); expect(f.movements).toHaveLength(2);
  });
  it('rejects/cancels proposals without stock mutation and enforces terminal transitions', async () => {
    const f = allocationFixture(), before = f.all(org, 'Inventory');
    for (const action of ['reject', 'cancel']) {
      const d = await proposal(f); const result = await post(f, `${path}/${d.id}/${action}`, { version: 1, reason: 'Reviewed by NGO' });
      expect(result.status).toBe(200); expect(result.body.data.status).toBe(action === 'reject' ? 'REJECTED' : 'CANCELLED');
      expect((await approve(f, d.id)).status).toBe(409); expect((await post(f, `${path}/${d.id}/cancel`, { version: 2, reason: 'Again' })).status).toBe(409);
    }
    expect(f.all(org, 'Inventory')).toEqual(before); expect(f.movements).toHaveLength(0);
  });
  it('rejects stale allocation versions and authoritative stock/demand shortages', async () => {
    const f = allocationFixture(), d = await proposal(f);
    expect((await approve(f, d.id, { version: 2, requirementVersion: 1 })).body.error.code).toBe('STALE_VERSION');
    const big = await proposal(f, { quantity: 101 });
    expect((await approve(f, big.id)).body.error.code).toBe('INSUFFICIENT_DEMAND');
    f.set('Inventory', { ...f.get('Inventory', 'CC-ALLOCATION_BLANKET')!, availableQuantity: 10, receivedQuantity: 10 });
    expect((await approve(f, d.id)).body.error.code).toBe('INSUFFICIENT_STOCK');
  });
  it('requires explicit NGO review of changed requirements before a still-valid proposal is approved', async () => {
    const f = allocationFixture(), d = await proposal(f);
    const changed = await request(f.app).patch('/api/v1/shelters/SH-ALLOCATION/requirements').set('Authorization', admin())
      .send({ version: 1, requirements: [{ resourceType: 'BLANKET', requiredQuantity: 80 }] });
    expect(changed.body.data.requirementVersion).toBe(2);
    expect((await approve(f, d.id)).body.error.code).toBe('STALE_REQUIREMENT_VERSION');
    expect((await approve(f, d.id, { version: 1, requirementVersion: 2 })).body.error.code).toBe('ALLOCATION_REVIEW_REQUIRED');
    const reviews = await request(f.app).get(`${path}/review-required`).set('Authorization', admin());
    expect(reviews.body.data.items.some((a: { id: string }) => a.id === d.id)).toBe(true);
    expect((await approve(f, d.id, { version: 1, requirementVersion: 2, acknowledgeRequirementChange: true })).status).toBe(200);
  });
  it('detects combined excess after requirement/availability changes without duplicate suggestions or stock mutations', async () => {
    const f = allocationFixture(), first = await proposal(f, { quantity: 50 }), second = await proposal(f, { quantity: 30 });
    expect((await approve(f, first.id)).status).toBe(200); expect((await approve(f, second.id)).status).toBe(200);
    const before = f.all(org, 'Inventory');
    await request(f.app).patch('/api/v1/shelters/SH-ALLOCATION/requirements').set('Authorization', admin()).send({ version: 1, requirements: [{ resourceType: 'BLANKET', requiredQuantity: 40 }] });
    const response = await request(f.app).get(`${path}/review-required`).set('Authorization', admin());
    const rows = response.body.data.items.filter((a: { shelterId: string }) => a.shelterId === 'SH-ALLOCATION');
    expect(rows).toHaveLength(2);
    expect(rows.reduce((n: number, a: { suggestedReleaseQuantity: number }) => n + a.suggestedReleaseQuantity, 0)).toBe(40);
    expect(rows.every((a: { review: { excessCommitmentQuantity: number } }) => a.review.excessCommitmentQuantity === 40)).toBe(true);
    expect(f.all(org, 'Inventory')).toEqual(before); expect(f.get('Allocation', first.id)!.status).toBe('APPROVED');
    const revision = f.get('Shelter', 'SH-ALLOCATION')!.requirementVersion;
    await request(f.app).patch('/api/v1/shelters/SH-ALLOCATION').set('Authorization', admin()).send({ version: 2, name: 'New display name' });
    expect(f.get('Shelter', 'SH-ALLOCATION')!.requirementVersion).toBe(revision);
  });
  it('suggests reassignment for locked transit commitments without releasing them', async () => {
    const f = allocationFixture(), d = await proposal(f, { quantity: 80 }); await approve(f, d.id);
    const allocation = f.get('Allocation', d.id)!, delivery = f.get('Delivery', `DL-${d.id}`)!;
    f.set('Allocation', { ...allocation, status: 'IN_TRANSIT' }); f.set('Delivery', { ...delivery, status: 'IN_TRANSIT', volunteerId: 'VOL-1' });
    f.set('Shelter', { ...f.get('Shelter', 'SH-ALLOCATION')!, needed: 40, requirementVersion: 2 });
    const review = allocationReviews(f.get('Shelter', 'SH-ALLOCATION')!, f.all(org, 'Allocation'), f.all(org, 'Delivery')).get(d.id)!;
    expect(review).toMatchObject({ suggestedReleaseQuantity: 0, suggestedReassignmentQuantity: 40, reviewRequired: true });
    expect((await post(f, `${path}/${d.id}/cancel`, { version: 2, reason: 'Review' })).body.error.code).toBe('INVALID_ALLOCATION_TRANSITION');
  });
  it('refuses cancellation after assignment, pickup or transit and never cancels delivered allocations', async () => {
    for (const status of ['PENDING', 'CLAIMED', 'PICKED_UP', 'IN_TRANSIT'] as const) {
      const f = allocationFixture(), d = await proposal(f); await approve(f, d.id);
      f.set('Delivery', { ...f.get('Delivery', `DL-${d.id}`)!, status, volunteerId: 'VOL-1' });
      const before = f.all(org, 'Inventory');
      expect((await post(f, `${path}/${d.id}/cancel`, { version: 2, reason: 'Cannot release' })).body.error.code).toBe('DELIVERY_ALREADY_CLAIMED');
      expect(f.all(org, 'Inventory')).toEqual(before);
    }
    const f = allocationFixture(); expect((await post(f, `${path}/AL-3/cancel`, { version: 1, reason: 'Cannot cancel' })).status).toBe(409);
  });
  it('restricts managers to assigned shelters and denies all management mutations', async () => {
    const f = allocationFixture(), d = await proposal(f), manager = authHeader('cognito-manager');
    expect((await request(f.app).get(`${path}/${d.id}`).set('Authorization', manager)).status).toBe(200);
    const v = await request(f.app).get(`${path}/${d.id}/validate`).set('Authorization', manager);
    expect(v.body.data.availableInventoryQuantity).toBeNull(); expect(v.body.data.canApprove).toBe(false);
    expect((await request(f.app).get(`${path}/AL-1`).set('Authorization', manager)).status).toBe(404);
    for (const action of ['approve', 'cancel', 'reject']) expect((await request(f.app).post(`${path}/${d.id}/${action}`).set('Authorization', manager).send({})).status).toBe(403);
    expect((await request(f.app).post(path).set('Authorization', manager).send(allocationBody())).status).toBe(403);
    f.set('Shelter', { ...f.get('Shelter', 'SH-ALLOCATION')!, assignedManagerId: null });
    expect((await request(f.app).get(`${path}/${d.id}`).set('Authorization', manager)).status).toBe(404);
  });
  it.each(['cognito-donor', 'cognito-volunteer'])('denies all allocation access to %s', async (sub) => {
    const f = allocationFixture(), header = authHeader(sub);
    for (const url of [path, `${path}/review-required`, `${path}/AL-1`, `${path}/AL-1/validate`]) expect((await request(f.app).get(url).set('Authorization', header)).status).toBe(403);
    expect((await request(f.app).post(path).set('Authorization', header).send(allocationBody())).status).toBe(403);
  });
  it('enforces authentication, tenant isolation and active parents', async () => {
    const f = allocationFixture(); expect((await request(f.app).get(path)).status).toBe(401);
    f.set('Allocation', { ...f.get('Allocation', 'AL-1')!, id: 'FOREIGN-ALLOCATION', organizationId: 'OTHER' });
    expect((await request(f.app).get(`${path}/FOREIGN-ALLOCATION`).set('Authorization', admin())).status).toBe(404);
    f.set('Shelter', { ...f.get('Shelter', 'SH-ALLOCATION')!, status: 'INACTIVE' });
    expect((await post(f, path, allocationBody())).body.error.code).toBe('INACTIVE_SHELTER');
    f.set('Shelter', { ...f.get('Shelter', 'SH-ALLOCATION')!, status: 'ACTIVE' });
    const d = await proposal(f); f.set('CollectionCentre', { ...f.get('CollectionCentre', 'CC-ALLOCATION')!, status: 'INACTIVE' });
    expect((await approve(f, d.id)).body.error.code).toBe('INACTIVE_CENTRE');
  });
  it('paginates with bound cursors, filters and compatible projections', async () => {
    const f = allocationFixture(), d = await proposal(f); const first = await request(f.app).get(`${path}?limit=1`).set('Authorization', admin());
    expect(first.body.data.nextCursor).toBeTypeOf('string');
    expect((await request(f.app).get(path).query({ limit: 1, cursor: first.body.data.nextCursor, status: 'PROPOSED' }).set('Authorization', admin())).status).toBe(400);
    expect((await request(f.app).get(path).query({ cursor: 'bad' }).set('Authorization', admin())).status).toBe(400);
    const filtered = await request(f.app).get(path).query({ status: 'PROPOSED', shelterId: 'SH-ALLOCATION', collectionCentreId: 'CC-ALLOCATION', resourceType: 'BLANKET', from: '2026-01-01T00:00:00Z', to: '2027-01-01T00:00:00Z' }).set('Authorization', admin());
    expect(filtered.body.data.items).toHaveLength(1); expect(filtered.body.data.items[0].id).toBe(d.id);
    const a = f.get('Allocation', d.id)!, s = f.get('Shelter', a.shelterId)!;
    expect(toFrontendAllocation(a, s)).toEqual({ shelter: d.shelter, quantity: 50 });
    expect(() => toFrontendAllocation(a, { ...s, organizationId: 'OTHER' })).toThrow();
    await approve(f, d.id); expect(toFrontendDelivery(f.get('Delivery', `DL-${d.id}`)!, s).status).toBe('Pending');
  });
  it('hides raw database errors and transaction metadata', async () => {
    const f = allocationFixture(); f.commit.mockRejectedValueOnce(new Error('AWS secret internal table error'));
    const result = await post(f, path, allocationBody()); expect(result.status).toBe(500);
    expect(JSON.stringify(result.body)).not.toMatch(/AWS|secret|table/);
  });
  it('rejects mismatched stored inventory dimensions without touching either stock bucket', async () => {
    const f = allocationFixture(), d = await proposal(f), before = f.all(org, 'Inventory');
    f.set('Allocation', { ...f.get('Allocation', d.id)!, inventoryId: 'CC-1_BLANKET' });
    expect((await approve(f, d.id)).body.error.code).toBe('ALLOCATION_REVIEW_REQUIRED');
    expect(f.all(org, 'Inventory')).toEqual(before);
  });
  it('does not bypass key fingerprint checks after approval or rejection', async () => {
    const f = allocationFixture(), d = await proposal(f);
    expect((await approve(f, d.id, { version: 1, requirementVersion: 1 }, 'same')).status).toBe(200);
    expect((await approve(f, d.id, { version: 1, requirementVersion: 1, acknowledgeRequirementChange: true }, 'same')).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    const rejected = await proposal(f, { quantity: 10 });
    const payload = { version: 1, reason: 'Reviewed and rejected' }, first = await post(f, `${path}/${rejected.id}/reject`, payload, 'reject-key');
    expect((await post(f, `${path}/${rejected.id}/reject`, payload, 'reject-key')).body).toEqual(first.body);
    expect((await post(f, `${path}/${rejected.id}/reject`, { ...payload, reason: 'Changed' }, 'reject-key')).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
  });
  it('accepts a trusted internal AI origin through the shared service contract only', async () => {
    const f = allocationFixture(), result = await f.service.propose(await f.actor(), createAllocationSchema.parse(allocationBody()), 'internal-source', 'internal-call', 'AI');
    expect(result.record.recommendationSource).toBe('AI');
    expect((await post(f, path, allocationBody({ recommendationSource: 'AI' }))).status).toBe(400);
    expect(f.movements).toHaveLength(0);
  });
});
