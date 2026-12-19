import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { availabilitySchema, deliveryActionSchema, deliveryConfirmationSchema, deliveryFailureSchema, deliveryQuerySchema, deliveryReassignmentSchema } from '../src/validators/deliveries';
import { deliveryStatus, hasCustody, terminalDelivery } from '../src/services/delivery-calculations';
import { inventoryMovementSchema } from '../src/models/inventory-movement';
import { buildDemoData } from '../src/database/demo-data';
import { parseEntity } from '../src/models/entities';
import { toFrontendDelivery } from '../src/integrations/frontend-dto';
import type { DeliveryService } from '../src/services/delivery-service';
import { cognitoApp } from './helpers/auth';
import { authHeader } from './helpers/management';

describe('Phase 07 validation and historical compatibility', () => {
  it.each([{ version: 0, destinationRevision: 1 }, { version: 1 }, { version: 1, destinationRevision: 0 }, { version: '1', destinationRevision: 1 },
    { version: 1, destinationRevision: 1, volunteerId: 'OTHER' }, { version: 1, destinationRevision: 1, organizationId: 'OTHER' },
    { version: 1, destinationRevision: 1, status: 'DELIVERED' }])('rejects invalid action metadata %j', (body) => expect(deliveryActionSchema.safeParse(body).success).toBe(false));
  it.each([{ version: 1, availability: 'BUSY' }, { version: 1, availability: 'AVAILABLE', completedDeliveryCount: 999 },
    { version: 1, availability: 'OFFLINE', activeDeliveryId: 'OTHER' }, { availability: 'AVAILABLE' }])('rejects privileged availability input %j', (body) => expect(availabilitySchema.safeParse(body).success).toBe(false));
  it.each(['', '  ', 'a'.repeat(1001)])('requires a bounded meaningful failure reason', (reason) => expect(deliveryFailureSchema.safeParse({ version: 1, destinationRevision: 1, reason }).success).toBe(false));
  it.each([{ limit: 0 }, { limit: 101 }, { status: 'LOST' }, { volunteerId: 'OTHER' }, { organizationId: 'OTHER' }])('rejects invalid list query %j', (query) => expect(deliveryQuerySchema.safeParse(query).success).toBe(false));
  it('requires explicit revisions and whole-bundle destination metadata', () => {
    expect(deliveryReassignmentSchema.safeParse({ version: 1, destinationRevision: 1, allocationVersion: 1, shelterId: 'SH-1', requirementVersion: 1, reason: 'NGO approved' }).success).toBe(true);
    expect(deliveryReassignmentSchema.safeParse({ version: 1, destinationRevision: 1, shelterId: 'SH-1', reason: 'NGO approved' }).success).toBe(false);
    expect(deliveryReassignmentSchema.safeParse({ version: 1, destinationRevision: 1, allocationVersion: 1, shelterId: 'SH-1', requirementVersion: 1, reason: 'NGO approved', quantity: 10 }).success).toBe(false);
    expect(deliveryConfirmationSchema.parse({ version: 1, destinationRevision: 1 }).confirm).toBe(false);
  });
  it('normalizes legacy pending assignments and transit without changing persisted records', () => {
    const legacy = parseEntity('Delivery', buildDemoData().find((r) => r.type === 'Delivery')!.entity);
    expect(deliveryStatus(legacy)).toBe('PENDING'); expect(deliveryStatus({ ...legacy, volunteerId: 'VOL-1' })).toBe('CLAIMED');
    expect(deliveryStatus({ ...legacy, status: 'In transit' })).toBe('IN_TRANSIT');
    for (const status of ['PICKED_UP', 'IN_TRANSIT', 'FAILED'] as const) expect(hasCustody({ ...legacy, status })).toBe(true);
    for (const status of ['DELIVERED', 'CANCELLED', 'RETURNED'] as const) expect(terminalDelivery({ ...legacy, status })).toBe(true);
    expect(legacy.status).toBe('Pending');
  });
  it('requires both allocation/delivery references for physical movements', () => {
    const base = { movementId: 'M', organizationId: 'ORG', centreId: 'CC', resourceType: 'BLANKET', quantity: 10, actorId: 'U', timestamp: new Date().toISOString(), correlationId: 'test' };
    for (const movementType of ['PICKED_UP', 'DELIVERED', 'RETURNED']) {
      expect(inventoryMovementSchema.safeParse({ ...base, movementType }).success).toBe(false);
      expect(inventoryMovementSchema.safeParse({ ...base, movementType, allocationId: 'A', deliveryId: 'D' }).success).toBe(true);
    }
  });
  it('preserves existing frontend delivery projections', () => {
    const records = buildDemoData(), d = parseEntity('Delivery', records.find((r) => r.type === 'Delivery')!.entity), s = parseEntity('Shelter', records.find((r) => r.type === 'Shelter')!.entity);
    expect(toFrontendDelivery(d, s)).toMatchObject({ id: d.id, status: 'Pending', volunteer: 'Unassigned' });
    expect(toFrontendDelivery({ ...d, status: 'DELIVERED' }, s).status).toBe('Delivered');
  });
});
describe('authenticated Phase 07 HTTP boundaries', () => {
  function fixture() {
    const base = cognitoApp({ AUTH_RATE_LIMIT_PER_MINUTE: '6000' });
    const perform = vi.fn(async (..._args: unknown[]) => ({ status: 200, record: { id: 'D', status: 'CLAIMED' } }));
    const service = { perform, list: vi.fn(async () => ({ items: [], nextCursor: null })), volunteer: vi.fn(async () => ({ id: 'V' })),
      availability: vi.fn(async () => ({ status: 200, record: { availability: 'OFFLINE' } })) } as unknown as DeliveryService;
    return { ...base, perform, app: createApp(base.config, base.logger, base.service, undefined, undefined, undefined, service) };
  }
  it('requires authentication for deliveries and volunteer information', async () => {
    const f = fixture();
    for (const url of ['/api/v1/deliveries', '/api/v1/volunteers/me']) expect((await request(f.app).get(url)).status).toBe(401);
  });
  it.each(['cognito-donor', 'cognito-manager'])('denies %s claim before invoking business persistence', async (sub) => {
    const f = fixture(); const result = await request(f.app).post('/api/v1/deliveries/D/claim').set('Authorization', authHeader(sub)).send({ version: 1, destinationRevision: 1 });
    expect(result.status).toBe(403); expect(f.perform).not.toHaveBeenCalled();
  });
  it('rejects ownership injection, malformed IDs and invalid idempotency keys before persistence', async () => {
    const f = fixture();
    expect((await request(f.app).post('/api/v1/deliveries/D/claim').set('Authorization', authHeader('cognito-volunteer')).send({ version: 1, destinationRevision: 1, volunteerId: 'V' })).status).toBe(400);
    expect((await request(f.app).post('/api/v1/deliveries/bad.id/claim').set('Authorization', authHeader('cognito-volunteer')).send({ version: 1, destinationRevision: 1 })).status).toBe(400);
    expect((await request(f.app).post('/api/v1/deliveries/D/claim').set('Authorization', authHeader('cognito-volunteer')).set('Idempotency-Key', 'bad key').send({ version: 1, destinationRevision: 1 })).status).toBe(400);
    expect(f.perform).not.toHaveBeenCalled();
  });
  it('passes trusted identity and normalized confirmation contract through the standard envelope', async () => {
    const f = fixture(); const result = await request(f.app).post('/api/v1/deliveries/D/pickup').set('Authorization', authHeader()).send({ version: 3, destinationRevision: 2, confirm: true });
    expect(result.status).toBe(200); expect(result.body.success).toBe(true);
    expect(f.perform.mock.calls[0]?.[0]).toMatchObject({ userId: 'USR-ADMIN', role: 'NGO_ADMIN' });
  });
  it('sanitizes internal database failures', async () => {
    const f = fixture(); f.perform.mockRejectedValueOnce(new Error('AWS secret internal custody table'));
    const result = await request(f.app).post('/api/v1/deliveries/D/claim').set('Authorization', authHeader('cognito-volunteer')).send({ version: 1, destinationRevision: 1 });
    expect(result.status).toBe(500); expect(JSON.stringify(result.body)).not.toMatch(/AWS|secret|custody table/);
  });
});
