import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { AuthService } from '../../src/auth/service';
import type { AuthContext } from '../../src/auth/types';
import { createDynamoDBDocumentClient } from '../../src/config/dynamodb';
import { localConfiguration, waitForDatabase } from '../../src/database/local';
import { setupTable } from '../../src/database/table';
import { seedDemoData } from '../../src/database/seed';
import { seedAuthDemoUsers } from '../../src/database/auth-demo';
import { seedDemoManagerAssignment } from '../../src/database/management-demo';
import { RecommendationSigner } from '../../src/integrations/ai/recommendation';
import { createRepositories } from '../../src/repositories';
import { IdentityRepository } from '../../src/repositories/identity-repository';
import { AllocationRepository, type AllocationStore } from '../../src/repositories/allocation-repository';
import { AISnapshotBuilder, allocationInput, reallocationInput, workFingerprint } from '../../src/services/ai-snapshot';
import { AIService } from '../../src/services/ai-service';
import { AllocationService } from '../../src/services/allocation-service';
import { demoConfig } from '../helpers/auth';

// No test can resolve cloud credentials or target a cloud table.
const local = localConfiguration({ ...process.env, NODE_ENV: 'test', DYNAMODB_ENDPOINT: process.env.DYNAMODB_TEST_ENDPOINT ?? 'http://127.0.0.1:8001' });
const table = `warmgrid-test-ai-${randomUUID()}`, org = 'NGO-DEMO-001';
const config = demoConfig({ AI_ENGINE_ENABLED: 'true', AI_RECOMMENDATION_SIGNING_KEY: randomBytes(32).toString('base64'),
  AUTH_RATE_LIMIT_PER_MINUTE: '6000', AI_RATE_LIMIT_PER_MINUTE: '300', DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: '100', DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT!, DYNAMODB_TABLE_NAME: table });
const client = createDynamoDBDocumentClient(config), repos = createRepositories(client, table, org);
const auth = new AuthService(config, { store: new IdentityRepository(client, table) });
const snapshots = new AISnapshotBuilder(config), allocations = new AllocationService(config), signer = new RecommendationSigner(config);
const ai = new AIService(config, { snapshots, allocations });
const app = createApp(config, undefined, auth, undefined, undefined, allocations, undefined, ai);
let token: string, actor: AuthContext, manager: AuthContext;
beforeAll(async () => {
  console.info(`AI integration isolated table retained: ${table}`);
  await waitForDatabase(client, 3); await setupTable(client, table); await seedDemoData(client, table); await seedAuthDemoUsers(client, table);
  await seedDemoManagerAssignment(client, config);
  const login = await request(app).post('/api/v1/auth/demo-login').send({ identityId: 'ngo-admin' });
  expect(login.status).toBe(200); token = login.body.data.accessToken; actor = await auth.authenticate(token);
  const other = await request(app).post('/api/v1/auth/demo-login').send({ identityId: 'shelter-manager' }); manager = await auth.authenticate(other.body.data.accessToken);
});
afterAll(() => client.destroy());
async function fixture() {
  const id = randomUUID(), base = (await repos.shelters.get('SH-105'))!, centre = (await repos.collectionCentres.get('CC-1'))!, stock = (await repos.inventory.get('CC-1_BLANKET'))!;
  const shelter = await repos.shelters.create({ ...base, id: `SH-${id}`, version: 1, requirementVersion: 1, needed: 100, received: 0,
    requirements: [{ resourceType: 'BLANKET', requiredQuantity: 100, availableQuantity: 0 }], createdAt: base.createdAt, updatedAt: base.createdAt });
  const c = await repos.collectionCentres.create({ ...centre, id: `CC-${id}`, version: 1, createdAt: centre.createdAt, updatedAt: centre.createdAt });
  const i = await repos.inventory.create({ ...stock, id: `${c.id}_BLANKET`, collectionCentreId: c.id, version: 1, availableQuantity: 100, receivedQuantity: 100,
    reservedQuantity: 0, inTransitQuantity: 0, distributedQuantity: 0, createdAt: stock.createdAt, updatedAt: stock.createdAt });
  const reference = signer.issue(actor, { shelterId: shelter.id, collectionCentreId: c.id, resourceType: 'BLANKET', quantity: 50, priorityScore: 70,
    explanation: 'Isolated trusted calculation fixture', shelterVersion: shelter.version, centreVersion: c.version,
    inventoryVersion: i.version, requirementVersion: 1, workFingerprint: workFingerprint(await repos.allocations.all(), await repos.deliveries.all(), shelter.id) });
  return { shelter, centre: c, inventory: i, reference };
}
const create = (f: Awaited<ReturnType<typeof fixture>>) => request(app).post('/api/v1/ai/allocation/create-proposal').set('Authorization', `Bearer ${token}`)
  .set('Idempotency-Key', f.reference.proposalKey).send({ recommendationRef: f.reference.recommendationRef });
describe('AI integration on isolated DynamoDB Local tables', () => {
  it('builds actual inventory and allocation-keyed incoming without modifying records', async () => {
    const before = await repos.inventory.all(), s = await snapshots.build(actor, ['SH-101'], true), input = allocationInput(s, org, { resourceTypes: ['BLANKET'] });
    expect(input.inventory!.find(i => i.id === 'CC-1_BLANKET')).toMatchObject({ availableQuantity: 390, reservedQuantity: 80, inTransitQuantity: 0, distributedQuantity: 30 });
    expect(input.confirmedIncoming!.filter(i => i.shelterId === 'SH-101').map(i => i.quantity)).toEqual([80]);
    expect(await repos.inventory.all()).toEqual(before); expect(s.metadata.transactional).toBe(false);
  });
  it('uses current database manager assignments and rejects tenant mismatch without enumeration', async () => {
    expect((await snapshots.build(manager, ['SH-105'])).shelters.map(s => s.id)).toEqual(['SH-105']);
    await expect(snapshots.build(manager, ['SH-101'])).rejects.toHaveProperty('code', 'RESOURCE_UNAVAILABLE');
    await expect(snapshots.build({ ...actor, organizationId: 'FOREIGN' }, ['SH-105'])).rejects.toHaveProperty('code', 'RESOURCE_UNAVAILABLE');
    await expect(snapshots.build(manager, ['SH-105', 'FOREIGN'])).rejects.toHaveProperty('code', 'RESOURCE_UNAVAILABLE');
  });
  it('deduplicates concurrent proposals atomically and replays through a new service instance', async () => {
    const f = await fixture(), before = await repos.inventory.get(f.inventory.id), deliveries = await repos.deliveries.all();
    const responses = await Promise.all(Array.from({ length: 8 }, () => create(f)));
    expect(responses.every(r => r.status === 201)).toBe(true); const ids = new Set(responses.map(r => r.body.data.id)); expect(ids.size).toBe(1);
    const fresh = new AIService(config);
    const replay = await fresh.createProposal(actor, f.reference.recommendationRef, f.reference.proposalKey, { requestId: 'restart-replay' });
    expect(replay.record.id).toBe(responses[0]!.body.data.id); expect(replay.record.status).toBe('PROPOSED');
    expect(await repos.inventory.get(f.inventory.id)).toEqual(before); expect(await repos.deliveries.all()).toEqual(deliveries);
    expect((await repos.auditLogs.all()).filter(a => a.targetId === replay.record.id)).toHaveLength(1);
  });
  it('rejects inventory changes after recommendation without creating a proposal', async () => {
    const f = await fixture(); await repos.inventory.replace({ ...f.inventory, availableQuantity: 0, distributedQuantity: 100 }, f.inventory.version);
    const r = await create(f); expect(r.status).toBe(409); expect(r.body.error.code).toBe('AI_STALE_RECOMMENDATION');
    expect((await repos.allocations.all()).filter(a => a.shelterId === f.shelter.id)).toHaveLength(0);
  });
  it('conditionally rejects inventory changed between preparation and transaction commit', async () => {
    const f = await fixture(); let raced = false;
    const guarded = new AllocationService(config, (tenant): AllocationStore => {
      const actual = new AllocationRepository(client, table, tenant);
      return { repo: actual.repo.bind(actual), replay: actual.replay.bind(actual), work: actual.work.bind(actual), commit: async change => {
        if (!raced) { raced = true; await repos.inventory.replace({ ...f.inventory, availableQuantity: 0, distributedQuantity: 100 }, 1); }
        await actual.commit(change);
      } };
    });
    const service = new AIService(config, { allocations: guarded });
    await expect(service.createProposal(actor, f.reference.recommendationRef, f.reference.proposalKey, { requestId: 'stock-race' })).rejects.toHaveProperty('code', 'AI_STALE_RECOMMENDATION');
    expect(raced).toBe(true); expect((await repos.allocations.all()).filter(a => a.shelterId === f.shelter.id)).toHaveLength(0);
  });
  it('rejects requirements changed after recommendation', async () => {
    const f = await fixture(); await repos.shelters.replace({ ...f.shelter, requirementVersion: 2, needed: 0, requirements: [{ resourceType: 'BLANKET', requiredQuantity: 0, availableQuantity: 0 }] }, 1);
    expect((await create(f)).body.error.code).toBe('AI_STALE_RECOMMENDATION');
  });
  it('rejects recommendations after new commitments appear', async () => {
    const f = await fixture(); await allocations.propose(actor, { shelterId: f.shelter.id, collectionCentreId: f.centre.id, resourceType: 'BLANKET', quantity: 10, priorityScore: 0, explanation: 'Independent proposal' }, randomUUID(), 'commitment-change');
    expect((await create(f)).body.error.code).toBe('AI_STALE_RECOMMENDATION');
  });
  it('requires a separate existing approval action before reserving stock or creating a delivery', async () => {
    const f = await fixture(), created = await create(f); expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    expect((await repos.inventory.get(f.inventory.id))!.reservedQuantity).toBe(0);
    const approved = await allocations.approve(actor, id, { version: 1, requirementVersion: 1, acknowledgeRequirementChange: false }, randomUUID(), 'explicit-approval');
    expect(approved.record.status).toBe('APPROVED');
    const stock = (await repos.inventory.get(f.inventory.id))!; expect(stock.availableQuantity).toBe(50); expect(stock.reservedQuantity).toBe(50);
    expect(stock.receivedQuantity).toBe(stock.availableQuantity + stock.reservedQuantity + stock.inTransitQuantity + stock.distributedQuantity);
    expect((await repos.deliveries.all()).filter(d => d.allocationId === id)).toHaveLength(1);
  });
  it('replays successful conversion after subsequent stock changes without reserving again', async () => {
    const f = await fixture(), first = await create(f); expect(first.status).toBe(201);
    await repos.inventory.replace({ ...f.inventory, availableQuantity: 0, distributedQuantity: 100 }, 1);
    const second = await create(f); expect(second.status).toBe(201); expect(second.body.data).toEqual(first.body.data);
  });
  it('keeps custody and bundle quantities in reallocation snapshots without exposing volunteer identities', async () => {
    const snapshot = await snapshots.build(actor, ['SH-101', 'SH-102'], true), input = reallocationInput(snapshot, org, 24);
    const transit = input.deliveries.find(d => d.deliveryId === 'DL-2')!;
    expect(transit).toMatchObject({ quantity: 60, status: 'In transit', hasAssignedVolunteer: true });
    expect(transit.currentCoordinates).toBeUndefined(); expect(transit.custodyStatus).toBeUndefined(); expect(JSON.stringify(input)).not.toContain('VOL-1');
  });
  it('scopes signed provenance to the original organization and actor', async () => {
    const f = await fixture(); await expect(ai.createProposal({ ...actor, organizationId: 'FOREIGN' }, f.reference.recommendationRef, f.reference.proposalKey, { requestId: 'foreign' })).rejects.toHaveProperty('code', 'AI_INVALID_RECOMMENDATION');
    await expect(ai.createProposal(manager, f.reference.recommendationRef, f.reference.proposalKey, { requestId: 'manager' })).rejects.toHaveProperty('code', 'FORBIDDEN');
  });
});
