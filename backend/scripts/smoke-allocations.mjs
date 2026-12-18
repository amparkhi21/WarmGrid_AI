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
const { createRepositories } = require('../dist/repositories/index.js');
const { createApp } = require('../dist/app.js');

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('HTTP smoke tests are local only');
  const local = localConfiguration({ ...process.env, AUTH_MODE: 'disabled', LOCAL_DEMO_AUTH_ENABLED: 'false', DEMO_TOKEN_SIGNING_KEY: undefined,
    DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT ?? 'http://127.0.0.1:8001' });
  const table = `warmgrid-test-http-allocations-${randomUUID()}`;
  const config = loadEnvironment({ ...process.env, NODE_ENV: 'development', AUTH_MODE: 'demo', LOCAL_DEMO_AUTH_ENABLED: 'true',
    DEMO_TOKEN_SIGNING_KEY: randomBytes(32).toString('base64'), AUTH_REQUIRED_SCOPES: '', LOG_LEVEL: 'silent',
    AUTH_RATE_LIMIT_PER_MINUTE: '6000', DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: '100', DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT, DYNAMODB_TABLE_NAME: table });
  const client = createDynamoDBDocumentClient(config), repos = createRepositories(client, table, 'NGO-DEMO-001');
  let server;
  try {
    await waitForDatabase(client, 3); await setupTable(client, table); await seedDemoData(client, table); await seedAuthDemoUsers(client, table);
    server = createApp(config).listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(), base = `http://127.0.0.1:${address.port}/api/v1`; let checked = 0;
    async function api(method, path, body, token, expected = 200, key) {
      const response = await fetch(`${base}${path}`, { method, headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
      }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const payload = await response.json(); assert.equal(response.status, expected, `${method} ${path}: ${payload.error?.code ?? 'success'}`);
      assert.equal(payload.success, expected < 400); checked++; return payload.data;
    }
    const admin = (await api('POST', '/auth/demo-login', { identityId: 'ngo-admin' })).accessToken;
    const manager = (await api('POST', '/auth/demo-login', { identityId: 'shelter-manager' })).accessToken;
    const donor = (await api('POST', '/auth/demo-login', { identityId: 'donor' })).accessToken;
    await api('GET', '/allocations', undefined, undefined, 401);
    await api('GET', '/allocations', undefined, donor, 403);
    await api('POST', '/shelters', { id: 'SH-HTTP-ALLOCATION', name: 'Fictional allocation smoke shelter', address: '1 Fiction Lane', city: 'Smoke City',
      state: 'Smoke State', lat: 28.6, lng: 77.2, maxCapacity: 100, currentOccupancy: 60, assignedManagerId: 'USR-MANAGER',
      requirements: [{ resourceType: 'BLANKET', requiredQuantity: 100, availableQuantity: 0 }] }, admin, 201);
    const before = await api('GET', '/inventory/summary', undefined, admin);
    const body = { shelterId: 'SH-HTTP-ALLOCATION', collectionCentreId: 'CC-1', resourceType: 'BLANKET', quantity: 80 };
    const a = await api('POST', '/allocations', body, admin, 201, 'smoke-propose'); assert.equal(a.status, 'PROPOSED');
    assert.deepEqual(await api('GET', '/inventory/summary', undefined, admin), before);
    assert.deepEqual(await api('POST', '/allocations', body, admin, 201, 'smoke-propose'), a);
    await api('POST', '/allocations', { ...body, quantity: 81 }, admin, 409, 'smoke-propose');
    await api('POST', '/allocations', { ...body, recommendationSource: 'AI' }, admin, 400);
    await api('POST', '/allocations', body, manager, 403);
    assert.equal((await api('GET', `/allocations/${a.id}`, undefined, manager)).allocationId, a.id);
    assert.equal((await api('GET', `/allocations/${a.id}/validate`, undefined, admin)).eligibleForApproval, true);
    await api('POST', `/allocations/${a.id}/approve`, { version: 1, requirementVersion: 1 }, manager, 403);
    const approved = await api('POST', `/allocations/${a.id}/approve`, { version: 1, requirementVersion: 1 }, admin, 200, 'smoke-approve');
    assert.equal(approved.status, 'APPROVED');
    assert.equal((await repos.deliveries.get(approved.deliveryId)).status, 'PENDING');
    assert.deepEqual(await api('POST', `/allocations/${a.id}/approve`, { version: 1, requirementVersion: 1 }, admin, 200, 'smoke-approve'), approved);
    await api('POST', `/allocations/${a.id}/approve`, { version: 1, requirementVersion: 1 }, admin, 409, 'different-approve');
    const reserved = await api('GET', '/inventory/summary', undefined, admin);
    assert.equal(before.totals.availableQuantity - reserved.totals.availableQuantity, 80);
    assert.equal(reserved.totals.reservedQuantity - before.totals.reservedQuantity, 80);
    assert.equal(reserved.totals.totalReceivedQuantity, before.totals.totalReceivedQuantity);
    const changed = await api('PATCH', '/shelters/SH-HTTP-ALLOCATION/requirements', { version: 1, requirements: [{ resourceType: 'BLANKET', requiredQuantity: 40 }] }, manager);
    assert.equal(changed.requirementVersion, 2);
    const reviews = await api('GET', '/allocations/review-required?shelterId=SH-HTTP-ALLOCATION&limit=100', undefined, admin);
    assert.equal(reviews.items.length, 1); assert.equal(reviews.items[0].suggestedReleaseQuantity, 40);
    assert.equal(reviews.items[0].review.excessCommitmentQuantity, 40);
    assert.deepEqual(await api('GET', '/inventory/summary', undefined, admin), reserved);
    const cancelled = await api('POST', `/allocations/${a.id}/cancel`, { version: 2, reason: 'NGO reviewed changed demand' }, admin, 200, 'smoke-cancel');
    assert.equal(cancelled.status, 'CANCELLED'); assert.equal((await repos.deliveries.get(approved.deliveryId)).status, 'CANCELLED');
    assert.deepEqual(await api('POST', `/allocations/${a.id}/cancel`, { version: 2, reason: 'NGO reviewed changed demand' }, admin, 200, 'smoke-cancel'), cancelled);
    await api('POST', `/allocations/${a.id}/cancel`, { version: 3, reason: 'Duplicate release' }, admin, 409);
    const restored = await api('GET', '/inventory/summary', undefined, admin); assert.deepEqual(restored, before);
    const movements = await api('GET', `/inventory/transactions?allocationId=${a.id}&limit=100`, undefined, admin);
    assert.deepEqual(movements.items.map((m) => m.movementType).sort(), ['RESERVATION_RELEASED', 'STOCK_RESERVED']);
    const rejected = await api('POST', '/allocations', { ...body, quantity: 10 }, admin, 201);
    assert.equal((await api('POST', `/allocations/${rejected.id}/reject`, { version: 1, reason: 'NGO decision' }, admin)).status, 'REJECTED');
    await api('GET', '/allocations?status=APPROVED&limit=1', undefined, admin);
    const totals = restored.totals;
    assert.equal(totals.totalReceivedQuantity, totals.availableQuantity + totals.reservedQuantity + totals.inTransitQuantity + totals.distributedQuantity);
    console.log(JSON.stringify({ status: 'passed', httpRequestsChecked: checked, reservationQuantity: 80, detectedExcess: 40, releaseQuantity: 80,
      inventoryRestored: true, pendingDeliveryCreatedAndCancelled: true, reservationMovements: 1, releaseMovements: 1, conservationVerified: true,
      retainedIsolatedTable: table, bindAddress: address.address, port: address.port }, null, 2));
  } finally {
    if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
    client.destroy();
  }
}
main().catch((error) => { console.error(error instanceof Error ? error.message : 'Allocation HTTP smoke failed'); process.exitCode = 1; });
