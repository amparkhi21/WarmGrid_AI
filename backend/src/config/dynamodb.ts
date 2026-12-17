import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { loadEnvironment, type Environment } from './env';

// Construction performs no I/O. The SDK resolves credentials lazily on send().
// Do not supply static credentials, even when a local endpoint is configured.
export function createDynamoDBDocumentClient(config: Environment = loadEnvironment()) {
  const client = new DynamoDBClient({
    region: config.AWS_REGION,
    ...(config.DYNAMODB_ENDPOINT ? { endpoint: config.DYNAMODB_ENDPOINT } : {}),
  });
  return DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true },
  });
}
