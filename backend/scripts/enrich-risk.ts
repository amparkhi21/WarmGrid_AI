import { createDynamoDBDocumentClient } from '../src/config/dynamodb';
import { localConfiguration } from '../src/database/local';
import { assertDemoRiskTarget, enrichDemoRisk } from '../src/database/demo-risk';

async function main() {
  const args = process.argv.slice(2);
  if (args.some(a => !['--apply', '--dry-run'].includes(a)) || (args.includes('--apply') && args.includes('--dry-run'))) {
    throw new Error('Usage: npm run demo:enrich-risk -- [--dry-run | --apply]');
  }
  const config = localConfiguration({ ...process.env, DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT ?? 'http://127.0.0.1:8001' });
  assertDemoRiskTarget(config);
  const client = createDynamoDBDocumentClient(config);
  try { console.log(JSON.stringify(await enrichDemoRisk(client, config, args.includes('--apply')), null, 2)); }
  finally { client.destroy(); }
}
void main().catch(error => { console.error(error instanceof Error ? error.message : 'Enrichment failed'); process.exitCode = 1; });
