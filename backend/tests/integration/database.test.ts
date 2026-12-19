import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { DescribeTableCommand, CreateTableCommand } from '@aws-sdk/client-dynamodb';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { createDynamoDBDocumentClient } from '../../src/config/dynamodb';
import { localConfiguration, waitForDatabase } from '../../src/database/local';
import { setupTable } from '../../src/database/table';
import { seedDemoData } from '../../src/database/seed';
import { verifyDemoData } from '../../src/database/verify';
import { buildDemoData, DEMO_ORGANIZATION_ID } from '../../src/database/demo-data';
import { createRepositories } from '../../src/repositories';
import { EntityRepository, RecordConflictError } from '../../src/repositories/entity-repository';
import { type Allocation, type EntityType, parseEntity } from '../../src/models/entities';
import { entityKey } from '../../src/repositories/keys';

const config = localConfiguration({ ...process.env, NODE_ENV: 'test',
  DYNAMODB_ENDPOINT: process.env.DYNAMODB_TEST_ENDPOINT ?? 'http://127.0.0.1:8001' });
const client = createDynamoDBDocumentClient(config);
const table = `warmgrid-test-${randomUUID()}`;
const repos = createRepositories(client, table, DEMO_ORGANIZATION_ID);
const record = <K extends EntityType>(type: K) => parseEntity(type, buildDemoData().find((r) => r.type === type)!.entity);
const newAllocation = (id: string, quantity: number): Allocation => ({ ...record('Allocation'), id, quantity });

beforeAll(async () => {
  console.info(`Integration table retained: ${table}`);
  await waitForDatabase(client, 3);
  await setupTable(client, table);
});
afterAll(() => client.destroy());

describe('real DynamoDB Local database foundation', () => {
  it('connects and creates the expected key schema and indexes', async () => {
    const result = await client.send(new DescribeTableCommand({ TableName: table }));
    expect(result.Table?.TableStatus).toBe('ACTIVE');
    expect(result.Table?.GlobalSecondaryIndexes?.map((g) => g.IndexName).sort()).toEqual(['GSI1', 'GSI2']);
    expect(result.Table?.BillingModeSummary?.BillingMode).toBe('PAY_PER_REQUEST');
  });
  it('repeats setup without replacing the table or deleting anything', async () => {
    expect((await setupTable(client, table)).created).toBe(false);
    expect((await setupTable(client, table)).created).toBe(false);
  });
  it('atomically seeds all records', async () => {
    expect(await seedDemoData(client, table)).toEqual({ inserted: 63, existing: 0 });
  });
  it('verifies counts, all references and inventory totals', async () => {
    const result = await verifyDemoData(client, table);
    expect(result.counts).toEqual({ Organization: 1, User: 9, Shelter: 5, CollectionCentre: 3,
      Inventory: 18, Donation: 10, Volunteer: 8, Allocation: 4, Delivery: 4, AuditLog: 1 });
    expect(result.totals).toEqual({ received: 1270, available: 1060, reserved: 80, inTransit: 60, distributed: 70 });
  });
  it('repeats and concurrently runs setup/seeding without duplicates or overwrites', async () => {
    await Promise.all([setupTable(client, table), setupTable(client, table)]);
    const before = await repos.shelters.get('SH-101');
    const results = await Promise.all([seedDemoData(client, table), seedDemoData(client, table)]);
    expect(results.every((r) => r.inserted === 0 && r.existing === 63)).toBe(true);
    expect(await repos.shelters.get('SH-101')).toEqual(before);
    expect((await repos.donations.all())).toHaveLength(10);
  });
  it.each(Object.keys({ Organization: 1, User: 1, Shelter: 1, CollectionCentre: 1, Inventory: 1,
    Donation: 1, Volunteer: 1, Allocation: 1, Delivery: 1, AuditLog: 1 }) as EntityType[])('provides validated CRUD with archival for %s', async (type) => {
    const org = type === 'Organization' ? 'CRUD-ORG' : `CRUD-${type}`;
    const repo = new EntityRepository(client, table, org, type);
    const original = record(type);
    const item = { ...original, organizationId: org, ...(type === 'Organization' ? { id: org } : {}) };
    await repo.create(item);
    expect(await repo.get(item.id)).toEqual(item);
    const updated = await repo.replace(item, 1);
    expect(updated.version).toBe(2);
    await repo.archive(item.id, 2);
    expect(await repo.get(item.id)).toBeUndefined();
    const retained = await client.send(new GetCommand({ TableName: table, Key: entityKey(org, type, item.id), ConsistentRead: true }));
    expect(retained.Item?.deletedAt).toBeTruthy();
    expect(retained.Item?.version).toBe(3);
    expect((await repo.all())).toEqual([]);
  });
  it('rejects duplicate records and stale optimistic versions', async () => {
    const item = (await repos.shelters.get('SH-101'))!;
    await expect(repos.shelters.create(item)).rejects.toBeInstanceOf(RecordConflictError);
    const updated = await repos.shelters.replace({ ...item, name: 'Demo North River Shelter Updated' }, item.version);
    expect(updated.version).toBe(2);
    await expect(repos.shelters.replace(item, item.version)).rejects.toBeInstanceOf(RecordConflictError);
  });
  it('preserves edited demo records when seeding again', async () => {
    const before = await repos.shelters.get('SH-101');
    expect((await seedDemoData(client, table)).inserted).toBe(0);
    expect(await repos.shelters.get('SH-101')).toEqual(before);
  });
  it('allows exactly one concurrent conditional replacement', async () => {
    const item = (await repos.shelters.get('SH-102'))!;
    const results = await Promise.allSettled([
      repos.shelters.replace({ ...item, temp: 2 }, item.version),
      repos.shelters.replace({ ...item, temp: 4 }, item.version),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect((await repos.shelters.get(item.id))?.version).toBe(item.version + 1);
  });
  it('isolates reads, writes, indexes and cursor reuse by organization', async () => {
    const other = createRepositories(client, table, 'OTHER-ORG');
    expect(await other.shelters.get('SH-101')).toBeUndefined();
    expect((await other.shelters.list()).items).toEqual([]);
    expect((await other.shelters.list({ status: 'ACTIVE' })).items).toEqual([]);
    expect((await other.shelters.list({ relatedId: 'Critical' })).items).toEqual([]);
    await expect(other.shelters.create(record('Shelter'))).rejects.toThrow('Organization mismatch');
    const page = await repos.shelters.list({ limit: 1 });
    await expect(other.shelters.list({ cursor: page.cursor! })).rejects.toThrow('Pagination scope mismatch');
    const forged = JSON.parse(Buffer.from(page.cursor!, 'base64url').toString());
    forged.scope = JSON.stringify([table, 'ORG#OTHER-ORG#TYPE#Shelter', null, 'ORG#OTHER-ORG#TYPE#Shelter']);
    await expect(other.shelters.list({ cursor: Buffer.from(JSON.stringify(forged)).toString('base64url') })).rejects.toThrow();
  });
  it('paginates base, status and relationship access patterns without duplicates', async () => {
    for (const query of [{}, { status: 'ACTIVE' }, { relatedId: 'High' }]) {
      const ids: string[] = []; let cursor: string | undefined;
      do {
        const page = await repos.shelters.list({ ...query, limit: 1, ...(cursor ? { cursor } : {}) });
        ids.push(...page.items.map((i) => i.id)); cursor = page.cursor;
      } while (cursor);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength('relatedId' in query ? 2 : 5);
    }
    const cursor = (await repos.shelters.list({ status: 'ACTIVE', limit: 1 })).cursor!;
    await expect(repos.shelters.list({ relatedId: 'High', cursor })).rejects.toThrow();
  });
  it('rejects invalid inventory before writing', async () => {
    const stock = (await repos.inventory.get('CC-1_BLANKET'))!;
    await expect(repos.inventory.replace({ ...stock, availableQuantity: -1 }, stock.version)).rejects.toThrow();
    expect(await repos.inventory.get(stock.id)).toEqual(stock);
  });
  it('rolls back an entire reservation when a referenced shelter is missing', async () => {
    const stock = (await repos.inventory.get('CC-1_BLANKET'))!;
    await expect(repos.inventory.reserve({ ...newAllocation('AL-BAD', 10), shelterId: 'MISSING' }, stock.version)).rejects.toThrow();
    expect(await repos.inventory.get(stock.id)).toEqual(stock);
    expect(await repos.allocations.get('AL-BAD')).toBeUndefined();
  });
  it('atomically reserves inventory and rejects duplicate allocation IDs', async () => {
    const allocation = newAllocation('AL-RESERVE', 10);
    const stock = (await repos.inventory.get('CC-1_BLANKET'))!;
    const next = await repos.inventory.reserve(allocation, stock.version);
    expect(next.availableQuantity).toBe(stock.availableQuantity - 10);
    expect(next.reservedQuantity).toBe(stock.reservedQuantity + 10);
    await expect(repos.inventory.reserve(allocation, next.version)).rejects.toThrow();
    expect(await repos.inventory.get(stock.id)).toEqual(next);
  });
  it('prevents overdraw and double spending under concurrent reservations', async () => {
    const stock = (await repos.inventory.get('CC-1_BLANKET'))!;
    const results = await Promise.allSettled([
      repos.inventory.reserve(newAllocation('AL-RACE-1', 5), stock.version),
      repos.inventory.reserve(newAllocation('AL-RACE-2', 5), stock.version),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const next = (await repos.inventory.get(stock.id))!;
    expect(next.availableQuantity).toBe(stock.availableQuantity - 5);
    await expect(repos.inventory.reserve(newAllocation('AL-OVERDRAW', 99999), next.version)).rejects.toThrow();
    expect(await repos.inventory.get(stock.id)).toEqual(next);
  });
  it('prevents two volunteers from claiming the same delivery', async () => {
    const pending = (await repos.deliveries.get('DL-1'))!;
    const results = await Promise.allSettled([
      repos.deliveries.claim(pending.id, 'VOL-4', pending.version),
      repos.deliveries.claim(pending.id, 'VOL-5', pending.version),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const delivery = (await repos.deliveries.get(pending.id))!;
    expect(['VOL-4', 'VOL-5']).toContain(delivery.volunteerId);
    expect((await repos.volunteers.get(delivery.volunteerId!))?.status).toBe('BUSY');
  });
  it('rolls back a claim when a volunteer is already busy or missing', async () => {
    const pending = { ...record('Delivery'), id: 'DL-BUSY-CHECK' };
    await repos.deliveries.create(pending);
    for (const volunteer of ['VOL-1', 'MISSING']) await expect(repos.deliveries.claim(pending.id, volunteer, 1)).rejects.toThrow();
    expect(await repos.deliveries.get(pending.id)).toEqual(pending);
    await repos.deliveries.archive(pending.id, 1);
  });
  it('verifies final inventory and relationship consistency after transactional changes', async () => {
    const report = await verifyDemoData(client, table);
    expect(report.totals).toEqual({ received: 1270, available: 1045, reserved: 95, inTransit: 60, distributed: 70 });
  });
  it('refuses a partial seed without overwriting existing records', async () => {
    const partialTable = `${table}-partial`;
    await setupTable(client, partialTable);
    const partialRepo = createRepositories(client, partialTable, DEMO_ORGANIZATION_ID);
    await partialRepo.organizations.create(record('Organization'));
    await expect(seedDemoData(client, partialTable)).rejects.toThrow('Partial demo dataset');
    expect(await partialRepo.organizations.get(DEMO_ORGANIZATION_ID)).toEqual(record('Organization'));
    expect(await partialRepo.shelters.all()).toEqual([]);
  });
  it('preserves an incompatible existing table and reports the schema mismatch', async () => {
    const incompatible = `${table}-incompatible`;
    await client.send(new CreateTableCommand({ TableName: incompatible, BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }], KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }] }));
    await expect(setupTable(client, incompatible)).rejects.toThrow('incompatible');
    expect((await client.send(new DescribeTableCommand({ TableName: incompatible }))).Table?.KeySchema?.[0]?.AttributeName).toBe('id');
  });
  it('handles simultaneous first-time seeders without partial or duplicate records', async () => {
    const concurrentTable = `${table}-concurrent`;
    await Promise.all([setupTable(client, concurrentTable), setupTable(client, concurrentTable)]);
    const results = await Promise.all([seedDemoData(client, concurrentTable), seedDemoData(client, concurrentTable)]);
    expect(results.map((result) => result.inserted).sort((a, b) => a - b)).toEqual([0, 63]);
    expect((await verifyDemoData(client, concurrentTable)).counts.Donation).toBe(10);
  });
  it('does not overwrite a non-demo record that occupies a deterministic demo ID', async () => {
    const collisionTable = `${table}-collision`;
    await setupTable(client, collisionTable);
    const colliding = { ...record('Organization'), isDemo: false };
    const orgs = createRepositories(client, collisionTable, DEMO_ORGANIZATION_ID).organizations;
    await orgs.create(colliding);
    await expect(seedDemoData(client, collisionTable)).rejects.toThrow('non-demo record');
    expect(await orgs.get(DEMO_ORGANIZATION_ID)).toEqual(colliding);
  });
});
