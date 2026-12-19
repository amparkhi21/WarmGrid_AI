import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createDynamoDBDocumentClient } from '../src/config/dynamodb';
import { localConfiguration, waitForDatabase } from '../src/database/local';
import { setupTable } from '../src/database/table';
import { seedDemoData } from '../src/database/seed';
import { verifyDemoData } from '../src/database/verify';
import { seedAuthDemoUsers } from '../src/database/auth-demo';
import { seedDemoManagerAssignment } from '../src/database/management-demo';

async function main() {
  const command = process.argv[2];
  if (!['start', 'stop', 'ready', 'setup', 'seed', 'verify', 'auth-seed', 'management-seed'].includes(command ?? '')) throw new Error('Unknown database command');
  const config = localConfiguration();
  if (command === 'start' || command === 'stop') {
    const endpoint = new URL(config.DYNAMODB_ENDPOINT!);
    const result = spawnSync('docker', ['compose', '-f', resolve(__dirname, '../../infrastructure/docker-compose.yml'),
      ...(command === 'start' ? ['up', '-d', '--wait'] : ['stop'])], {
      stdio: 'inherit', env: { ...process.env, DYNAMODB_LOCAL_PORT: endpoint.port || '80' },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Docker Compose failed; check Docker Desktop and local port availability');
    if (command === 'stop') return;
  }
  const client = createDynamoDBDocumentClient(config);
  try {
    await waitForDatabase(client);
    if (command === 'setup') console.log(JSON.stringify(await setupTable(client, config.DYNAMODB_TABLE_NAME), null, 2));
    else if (command === 'seed') console.log(JSON.stringify(await seedDemoData(client, config.DYNAMODB_TABLE_NAME), null, 2));
    else if (command === 'auth-seed') console.log(JSON.stringify(await seedAuthDemoUsers(client, config.DYNAMODB_TABLE_NAME), null, 2));
    else if (command === 'management-seed') console.log(JSON.stringify(await seedDemoManagerAssignment(client, config), null, 2));
    else if (command === 'verify') console.log(JSON.stringify(await verifyDemoData(client, config.DYNAMODB_TABLE_NAME), null, 2));
    else console.log(`DynamoDB Local is ready at ${config.DYNAMODB_ENDPOINT}`);
  } finally { client.destroy(); }
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Local database command failed');
  process.exitCode = 1;
});
