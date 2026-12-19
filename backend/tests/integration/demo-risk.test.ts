import { randomUUID } from 'node:crypto';
import { ScanCommand, type ScanCommandOutput } from '@aws-sdk/lib-dynamodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDynamoDBDocumentClient } from '../../src/config/dynamodb';
import { enrichDemoRisk } from '../../src/database/demo-risk';
import { seedDemoData } from '../../src/database/seed';
import { setupTable } from '../../src/database/table';
import { EntityRepository } from '../../src/repositories/entity-repository';
import { fromItem } from '../../src/repositories/keys';
import { demoConfig } from '../helpers/auth';

const config = demoConfig({ DYNAMODB_TABLE_NAME: `warmgrid-test-risk-enrich-${randomUUID()}` });
const client = createDynamoDBDocumentClient(config), org = 'NGO-DEMO-001';
const shelters = new EntityRepository(client, config.DYNAMODB_TABLE_NAME, org, 'Shelter');
async function records() {
  const rows: Record<string, unknown>[] = []; let cursor: ScanCommandOutput['LastEvaluatedKey'];
  do { const page = await client.send(new ScanCommand({ TableName: config.DYNAMODB_TABLE_NAME, ConsistentRead: true,
    ...(cursor ? { ExclusiveStartKey: cursor } : {}) })); rows.push(...(page.Items ?? [])); cursor = page.LastEvaluatedKey;
  } while (cursor);
  return rows.sort((a, b) => `${a.PK}:${a.SK}`.localeCompare(`${b.PK}:${b.SK}`));
}
beforeAll(async () => { console.info(`Enrichment isolated table retained: ${config.DYNAMODB_TABLE_NAME}`);
  await setupTable(client, config.DYNAMODB_TABLE_NAME); await seedDemoData(client, config.DYNAMODB_TABLE_NAME); });
afterAll(() => client.destroy());

describe('risk demo enrichment on isolated DynamoDB Local', () => {
  it('dry-runs all five shelter plans without modifying a single item', async () => {
    const before = await records(), result = await enrichDemoRisk(client, config);
    expect(result.mode).toBe('DRY_RUN'); expect(result.changedCount).toBe(5);
    expect(await records()).toEqual(before);
  });
  it('applies once, reports before/after, and preserves all other records and shelter business fields', async () => {
    const before = await records(), result = await enrichDemoRisk(client, config, true), after = await records();
    expect(result.changedCount).toBe(5);
    expect(after.filter(r => r.entityType !== 'Shelter')).toEqual(before.filter(r => r.entityType !== 'Shelter'));
    for (const change of result.changes) {
      expect(change.after.requirements).toHaveLength(6);
      const { maxCapacity, vulnerablePopulation, requirements, requirementVersion, version, updatedAt, ...rest } = change.after;
      const { version: _version, updatedAt: _updated, ...previous } = change.before;
      expect(rest).toEqual(previous);
    }
    expect((await enrichDemoRisk(client, config, true)).changedCount).toBe(0);
    expect(await records()).toEqual(after);
  });
  it('rejects a non-demo shelter before writing any other changes', async () => {
    const s = (await shelters.get('SH-105'))!; await shelters.replace({ ...s, isDemo: false }, s.version);
    const before = await records();
    await expect(enrichDemoRisk(client, config, true)).rejects.toThrow('not an explicitly identified');
    expect(await records()).toEqual(before);
    const now = (await shelters.get('SH-105'))!; await shelters.replace({ ...now, isDemo: true }, now.version);
  });
  it('keeps completed legacy stock compatible and does not generate incoming records', async () => {
    const rows = await records();
    expect(rows.filter(r => r.entityType === 'Allocation')).toHaveLength(4);
    expect(rows.filter(r => r.entityType === 'Delivery')).toHaveLength(4);
    const s = (await shelters.get('SH-103'))!;
    expect(s.received).toBe(40); expect(s.requirements![0]!.availableQuantity).toBe(40);
    expect(fromItem(rows.find(r => r.entityType === 'Inventory' && r.id === 'CC-1_BLANKET')!)).toMatchObject({ availableQuantity: 390, reservedQuantity: 80 });
  });
});
