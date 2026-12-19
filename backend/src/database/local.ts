import { setTimeout } from 'node:timers/promises';
import { ListTablesCommand } from '@aws-sdk/client-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { loadEnvironment } from '../config/env';
import { assertLocalEndpoint } from '../config/local-endpoint';

export function localConfiguration(source: NodeJS.ProcessEnv = process.env) {
  if (source.NODE_ENV === 'production') throw new Error('Local database commands are forbidden in production');
  const port = source.DYNAMODB_LOCAL_PORT ?? '8001';
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('Invalid DYNAMODB_LOCAL_PORT');
  const config = loadEnvironment({ ...source, DYNAMODB_ENDPOINT: source.DYNAMODB_ENDPOINT ?? `http://127.0.0.1:${port}` });
  assertLocalEndpoint(config.DYNAMODB_ENDPOINT!);
  return config;
}

export async function waitForDatabase(client: DynamoDBDocumentClient, attempts = 30) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      await client.send(new ListTablesCommand({ Limit: 1 }), { abortSignal: AbortSignal.timeout(1500) });
      return;
    } catch {
      if (attempt === attempts - 1) throw new Error('DynamoDB Local is not ready; check Docker, loopback port and endpoint');
      await setTimeout(250);
    }
  }
}
