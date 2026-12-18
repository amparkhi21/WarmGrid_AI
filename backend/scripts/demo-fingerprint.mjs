// Read-only, loopback-only preservation evidence. Stores hashes, never raw records.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { localConfiguration } = require('../dist/database/local.js');
const { createDynamoDBDocumentClient } = require('../dist/config/dynamodb.js');
const { entitySchemas } = require('../dist/models/entities.js');
const { EntityRepository } = require('../dist/repositories/entity-repository.js');
const { requestFingerprint } = require('../dist/services/donation-service.js');
const { verifyDemoData } = require('../dist/database/verify.js');
const config = localConfiguration({ ...process.env, AUTH_MODE: 'disabled', LOCAL_DEMO_AUTH_ENABLED: 'false', DEMO_TOKEN_SIGNING_KEY: undefined,
  AI_ENGINE_ENABLED: 'false', DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT ?? 'http://127.0.0.1:8001' });
const client = createDynamoDBDocumentClient(config);
try {
  const rows = [];
  for (const type of Object.keys(entitySchemas)) for (const entity of await new EntityRepository(client, config.DYNAMODB_TABLE_NAME, 'NGO-DEMO-001', type).all()) rows.push({ type, id: entity.id, hash: requestFingerprint(entity) });
  rows.sort((a, b) => `${a.type}:${a.id}`.localeCompare(`${b.type}:${b.id}`));
  const result = { table: config.DYNAMODB_TABLE_NAME, count: rows.length, sha256: createHash('sha256').update(JSON.stringify(rows)).digest('hex'), records: rows, verification: await verifyDemoData(client, config.DYNAMODB_TABLE_NAME) };
  mkdirSync('.tmp', { recursive: true });
  if (process.argv[2] === 'compare') { assert.deepEqual(result, JSON.parse(readFileSync('.tmp/phase09-demo-before.json', 'utf8'))); console.log('Demo records unchanged'); }
  else { writeFileSync('.tmp/phase09-demo-before.json', JSON.stringify(result, null, 2)); }
  console.log(JSON.stringify({ table: result.table, count: result.count, sha256: result.sha256, ...result.verification }, null, 2));
} finally { client.destroy(); }
