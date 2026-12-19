import { TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { EntityRepository } from '../repositories/entity-repository';
import { parseEntity } from '../models/entities';
import { toItem } from '../repositories/keys';
import { buildDemoData, DEMO_ORGANIZATION_ID } from './demo-data';

export async function seedDemoData(client: DynamoDBDocumentClient, table: string) {
  const records = buildDemoData();
  async function existingCount() {
    let found = 0;
    for (const record of records) {
      const existing = await new EntityRepository(client, table, DEMO_ORGANIZATION_ID, record.type).get(record.entity.id);
      if (existing) {
        if (!existing.isDemo) throw new Error('Demo ID collides with a non-demo record; all existing data preserved');
        found++;
      }
    }
    return found;
  }
  const count = await existingCount();
  if (count === records.length) return { inserted: 0, existing: count };
  if (count) throw new Error('Partial demo dataset already exists; refusing to overwrite or infer inventory balances');
  try {
    await client.send(new TransactWriteCommand({ TransactItems: records.map(({ type, entity }) => ({
      Put: { TableName: table, Item: toItem(type, parseEntity(type, entity)), ConditionExpression: 'attribute_not_exists(PK)' },
    })) }));
    return { inserted: records.length, existing: 0 };
  } catch (error) {
    if (error instanceof Error && error.name === 'TransactionCanceledException' && await existingCount() === records.length) {
      return { inserted: 0, existing: records.length };
    }
    throw error;
  }
}
