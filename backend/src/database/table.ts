import {
  CreateTableCommand, DescribeTableCommand, waitUntilTableExists,
  type CreateTableCommandInput, type TableDescription,
} from '@aws-sdk/client-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

export function tableDefinition(tableName: string): CreateTableCommandInput {
  return {
    TableName: tableName, BillingMode: 'PAY_PER_REQUEST',
    KeySchema: [{ AttributeName: 'PK', KeyType: 'HASH' }, { AttributeName: 'SK', KeyType: 'RANGE' }],
    AttributeDefinitions: ['PK', 'SK', 'GSI1PK', 'GSI1SK', 'GSI2PK', 'GSI2SK'].map((AttributeName) => ({ AttributeName, AttributeType: 'S' })),
    GlobalSecondaryIndexes: ['GSI1', 'GSI2'].map((IndexName) => ({
      IndexName, KeySchema: [{ AttributeName: `${IndexName}PK`, KeyType: 'HASH' }, { AttributeName: `${IndexName}SK`, KeyType: 'RANGE' }],
      Projection: { ProjectionType: 'ALL' },
    })),
  };
}

function assertCompatible(table: TableDescription, tableName: string) {
  const expected = tableDefinition(tableName);
  const key = (schema: TableDescription['KeySchema']) => JSON.stringify([...(schema ?? [])].sort((a, b) => String(a.KeyType).localeCompare(String(b.KeyType))));
  if (key(table.KeySchema) !== key(expected.KeySchema)
    || table.BillingModeSummary?.BillingMode !== 'PAY_PER_REQUEST'
    || table.AttributeDefinitions?.some((attr) => attr.AttributeType !== 'S')
    || table.GlobalSecondaryIndexes?.length !== 2
    || expected.GlobalSecondaryIndexes?.some((index) => {
      const actual = table.GlobalSecondaryIndexes?.find((candidate) => candidate.IndexName === index.IndexName);
      return !actual || key(actual.KeySchema) !== key(index.KeySchema) || actual.Projection?.ProjectionType !== 'ALL';
    })) throw new Error('Existing table schema is incompatible; it has been preserved');
}

// Only used by local tooling and integration tests; never by server startup.
export async function setupTable(client: DynamoDBDocumentClient, tableName: string) {
  let created = false;
  try {
    await client.send(new DescribeTableCommand({ TableName: tableName }));
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'ResourceNotFoundException') throw error;
    try {
      await client.send(new CreateTableCommand(tableDefinition(tableName)));
      created = true;
    } catch (creationError) {
      if (!(creationError instanceof Error) || creationError.name !== 'ResourceInUseException') throw creationError;
    }
  }
  await waitUntilTableExists({ client, maxWaitTime: 30, minDelay: 1, maxDelay: 1 }, { TableName: tableName });
  const { Table } = await client.send(new DescribeTableCommand({ TableName: tableName }));
  if (!Table) throw new Error('Table description missing');
  assertCompatible(Table, tableName);
  return { tableName, created, status: Table.TableStatus };
}
