import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { loadEnvironment, type Environment } from './env';
import { assertLocalEndpoint } from './local-endpoint';

// Construction performs no I/O. The SDK resolves credentials lazily on send().
// Dummy signing credentials are supplied ONLY to validated DynamoDB Local.
export function createDynamoDBDocumentClient(config: Environment = loadEnvironment()) {
  if (config.NODE_ENV === 'production' && config.DYNAMODB_ENDPOINT) throw new Error('Local endpoint is forbidden in production');
  const client = new DynamoDBClient({
    region: config.AWS_REGION,
    ...(config.DYNAMODB_ENDPOINT ? {
      endpoint: assertLocalEndpoint(config.DYNAMODB_ENDPOINT),
      credentials: { accessKeyId: 'LOCALONLY', secretAccessKey: 'LOCALONLY' },
    } : {}),
  });
  return DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true },
  });
}
