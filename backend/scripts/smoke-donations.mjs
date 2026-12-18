import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { loadEnvironment } = require('../dist/config/env.js');
const { localConfiguration, waitForDatabase } = require('../dist/database/local.js');
const { createDynamoDBDocumentClient } = require('../dist/config/dynamodb.js');
const { setupTable } = require('../dist/database/table.js');
const { seedDemoData } = require('../dist/database/seed.js');
const { seedAuthDemoUsers } = require('../dist/database/auth-demo.js');
const { createApp } = require('../dist/app.js');

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('HTTP smoke tests are local only');
  const local = localConfiguration({ ...process.env, AUTH_MODE: 'disabled', LOCAL_DEMO_AUTH_ENABLED: 'false', DEMO_TOKEN_SIGNING_KEY: undefined,
    DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT ?? 'http://127.0.0.1:8001' });
  const table = `warmgrid-test-http-donations-${randomUUID()}`;
  const config = loadEnvironment({ ...process.env, NODE_ENV: 'development', AUTH_MODE: 'demo', LOCAL_DEMO_AUTH_ENABLED: 'true',
    DEMO_TOKEN_SIGNING_KEY: randomBytes(32).toString('base64'), AUTH_REQUIRED_SCOPES: '', LOG_LEVEL: 'silent',
    AUTH_RATE_LIMIT_PER_MINUTE: '6000', DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: '100',
    DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT, DYNAMODB_TABLE_NAME: table });
  const client = createDynamoDBDocumentClient(config);
  let server;
  try {
    await waitForDatabase(client, 3); await setupTable(client, table); await seedDemoData(client, table); await seedAuthDemoUsers(client, table);
    server = createApp(config).listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(), base = `http://127.0.0.1:${address.port}/api/v1`;
    let checked = 0;
    async function api(method, path, body, token, expected = 200, key) {
      const response = await fetch(`${base}${path}`, { method, headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
      }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const payload = await response.json();
      assert.equal(response.status, expected, `${method} ${path}: ${payload.error?.code ?? 'success'}`);
      assert.equal(payload.success, expected < 400); checked++; return payload.data;
    }
    const admin = (await api('POST', '/auth/demo-login', { identityId: 'ngo-admin' })).accessToken;
    const donor = (await api('POST', '/auth/demo-login', { identityId: 'donor' })).accessToken;
    const volunteer = (await api('POST', '/auth/demo-login', { identityId: 'volunteer' })).accessToken;
    await api('GET', '/donations', undefined, undefined, 401);
    await api('GET', '/collection-centres/eligible', undefined, donor);
    const before = await api('GET', '/inventory/summary?limit=1', undefined, admin);
    assert.equal(before.totals.totalReceivedQuantity, 1270);
    const body = { collectionCentreId: 'CC-1', resourceType: 'BLANKET', quantity: 50, notes: 'Fictional local HTTP smoke donation' };
    const d = await api('POST', '/donations', body, donor, 201, 'smoke-create');
    assert.equal(d.status, 'PENDING');
    assert.deepEqual(await api('GET', '/inventory/summary', undefined, admin), before);
    assert.deepEqual(await api('POST', '/donations', body, donor, 201, 'smoke-create'), d);
    await api('POST', '/donations', { ...body, quantity: 51 }, donor, 409, 'smoke-create');
    assert.equal((await api('GET', `/donations/${d.id}`, undefined, donor)).id, d.id);
    await api('POST', `/donations/${d.id}/receive`, {}, donor, 403);
    await api('GET', '/inventory', undefined, donor, 403);
    await api('POST', `/donations/${d.id}/receive`, {}, volunteer, 403);
    const receipt = await api('POST', `/donations/${d.id}/receive`, {}, admin, 200, 'smoke-receive');
    assert.equal(receipt.status, 'RECEIVED');
    assert.deepEqual(await api('POST', `/donations/${d.id}/receive`, {}, admin, 200, 'smoke-receive'), receipt);
    await api('POST', `/donations/${d.id}/receive`, {}, admin, 409, 'smoke-other-key');
    await api('POST', `/donations/${d.id}/cancel`, {}, donor, 409);
    const after = await api('GET', '/inventory/summary?limit=1', undefined, admin);
    assert.equal(after.totals.availableQuantity - before.totals.availableQuantity, 50);
    assert.equal(after.totals.totalReceivedQuantity - before.totals.totalReceivedQuantity, 50);
    const totals = after.totals;
    assert.equal(totals.totalReceivedQuantity, totals.availableQuantity + totals.reservedQuantity + totals.inTransitQuantity + totals.distributedQuantity);
    const movements = await api('GET', `/inventory/transactions?donationId=${d.id}`, undefined, admin);
    assert.equal(movements.items.length, 1); assert.equal(movements.items[0].quantity, 50);
    await api('GET', '/inventory?collectionCentreId=CC-1&resourceType=BLANKET', undefined, admin);
    await api('GET', '/inventory/low-stock?availability=OUT_OF_STOCK', undefined, admin);
    await api('GET', '/donations?status=RECEIVED&limit=1', undefined, admin);
    const cancelled = await api('POST', '/donations', { ...body, quantity: 2 }, donor, 201);
    assert.equal((await api('POST', `/donations/${cancelled.id}/cancel`, {}, donor)).status, 'CANCELLED');
    await api('POST', `/donations/${cancelled.id}/receive`, {}, admin, 409);
    assert.deepEqual(await api('GET', '/inventory/summary', undefined, admin), after);
    console.log(JSON.stringify({ status: 'passed', httpRequestsChecked: checked, inventoryIncrease: 50, receiptMovements: 1,
      conservationVerified: true, retainedIsolatedTable: table, bindAddress: address.address, port: address.port }, null, 2));
  } finally {
    if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
    client.destroy();
  }
}
main().catch((error) => { console.error(error instanceof Error ? error.message : 'Donation HTTP smoke failed'); process.exitCode = 1; });
