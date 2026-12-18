import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { loadEnvironment } = require('../dist/config/env.js');
const { localConfiguration, waitForDatabase } = require('../dist/database/local.js');
const { createDynamoDBDocumentClient } = require('../dist/config/dynamodb.js');
const { setupTable } = require('../dist/database/table.js');
const { buildDemoData, DEMO_ORGANIZATION_ID } = require('../dist/database/demo-data.js');
const { seedAuthDemoUsers } = require('../dist/database/auth-demo.js');
const { createRepositories } = require('../dist/repositories/index.js');
const { createApp } = require('../dist/app.js');

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('HTTP smoke tests are local only');
  const local = localConfiguration({ ...process.env, AUTH_MODE: 'disabled', LOCAL_DEMO_AUTH_ENABLED: 'false', DEMO_TOKEN_SIGNING_KEY: undefined,
    DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT ?? 'http://127.0.0.1:8001' });
  const table = `warmgrid-test-http-deliveries-${randomUUID()}`;
  const config = loadEnvironment({ ...process.env, NODE_ENV: 'development', AUTH_MODE: 'demo', LOCAL_DEMO_AUTH_ENABLED: 'true',
    DEMO_TOKEN_SIGNING_KEY: randomBytes(32).toString('base64'), AUTH_REQUIRED_SCOPES: '', LOG_LEVEL: 'silent',
    AUTH_RATE_LIMIT_PER_MINUTE: '6000', DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: '100', DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT, DYNAMODB_TABLE_NAME: table });
  const client = createDynamoDBDocumentClient(config), repos = createRepositories(client, table, DEMO_ORGANIZATION_ID);
  let server;
  try {
    await waitForDatabase(client, 3); await setupTable(client, table);
    // Fresh isolated fixtures: trusted demo members, one available volunteer,
    // and stock recorded through actual donation APIs. No legacy task is reset.
    const records = buildDemoData();
    await repos.organizations.create(records.find((r) => r.type === 'Organization').entity);
    for (const id of ['USR-ADMIN', 'USR-V1']) await repos.users.create(records.find((r) => r.type === 'User' && r.entity.id === id).entity);
    await seedAuthDemoUsers(client, table);
    const now = new Date().toISOString();
    await repos.volunteers.create({ id: 'VOL-HTTP', organizationId: DEMO_ORGANIZATION_ID, userId: 'USR-V1', name: 'Fictional HTTP Volunteer',
      status: 'AVAILABLE', completedDeliveryCount: 0, version: 1, isDemo: true, createdAt: now, updatedAt: now });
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
    const volunteer = (await api('POST', '/auth/demo-login', { identityId: 'volunteer' })).accessToken;
    const manager = (await api('POST', '/auth/demo-login', { identityId: 'shelter-manager' })).accessToken;
    const donor = (await api('POST', '/auth/demo-login', { identityId: 'donor' })).accessToken;
    await api('GET', '/volunteers', undefined, undefined, 401); await api('GET', '/deliveries', undefined, donor, 403);
    let profile = await api('GET', '/volunteers/me', undefined, volunteer); assert.equal(profile.availability, 'AVAILABLE');
    profile = await api('PATCH', '/volunteers/me/availability', { version: profile.version, availability: 'OFFLINE' }, volunteer, 200, 'offline');
    assert.equal(profile.availability, 'OFFLINE');
    profile = await api('PATCH', '/volunteers/me/availability', { version: profile.version, availability: 'AVAILABLE' }, volunteer, 200, 'online');
    await api('POST', '/collection-centres', { id: 'CC-HTTP', name: 'Fictional HTTP Centre', address: '1 Fiction Lane', city: 'Smoke City', state: 'Smoke State', lat: 28.6, lng: 77.2 }, admin, 201);
    for (const id of ['SH-HTTP-A', 'SH-HTTP-B']) await api('POST', '/shelters', { id, name: `Fictional ${id}`, address: '2 Fiction Lane', city: 'Smoke City', state: 'Smoke State',
      lat: 28.6, lng: 77.2, maxCapacity: 100, currentOccupancy: 80, assignedManagerId: 'USR-MANAGER', requirements: [{ resourceType: 'BLANKET', requiredQuantity: 100, availableQuantity: 0 }] }, admin, 201);
    const donation = await api('POST', '/donations', { collectionCentreId: 'CC-HTTP', resourceType: 'BLANKET', quantity: 100 }, admin, 201, 'donation');
    await api('POST', `/donations/${donation.id}/receive`, {}, admin, 200, 'receive');
    async function allocation(quantity, requirementVersion) {
      const a = await api('POST', '/allocations', { shelterId: 'SH-HTTP-B', collectionCentreId: 'CC-HTTP', resourceType: 'BLANKET', quantity }, admin, 201);
      return api('POST', `/allocations/${a.id}/approve`, { version: 1, requirementVersion }, admin);
    }
    const original = await api('POST', '/allocations', { shelterId: 'SH-HTTP-A', collectionCentreId: 'CC-HTTP', resourceType: 'BLANKET', quantity: 40 }, admin, 201);
    const approved = await api('POST', `/allocations/${original.id}/approve`, { version: 1, requirementVersion: 1 }, admin);
    const available = await api('GET', '/deliveries/available?limit=100', undefined, volunteer);
    assert.equal(available.items.length, 1); assert.equal(available.items[0].destination, undefined);
    let d = await api('GET', `/deliveries/${approved.deliveryId}`, undefined, volunteer);
    const body = (record, extra = {}) => ({ version: record.version, destinationRevision: record.destinationRevision, ...extra });
    const claimBody = body(d); d = await api('POST', `/deliveries/${d.id}/claim`, claimBody, volunteer, 200, 'claim');
    assert.deepEqual(await api('POST', `/deliveries/${d.id}/claim`, claimBody, volunteer, 200, 'claim'), d);
    assert.equal((await api('GET', '/volunteers/me', undefined, volunteer)).activeDeliveryId, d.id);
    await api('POST', `/deliveries/${d.id}/pickup`, body(d, { confirm: true }), volunteer, 403);
    d = await api('POST', `/deliveries/${d.id}/pickup`, body(d), volunteer, 200, 'pickup-request');
    const pickupBody = body(d, { confirm: true }); d = await api('POST', `/deliveries/${d.id}/pickup`, pickupBody, admin, 200, 'pickup-confirm');
    assert.equal(d.status, 'PICKED_UP'); assert.deepEqual(await api('POST', `/deliveries/${d.id}/pickup`, pickupBody, admin, 200, 'pickup-confirm'), d);
    d = await api('POST', `/deliveries/${d.id}/start-transit`, body(d), volunteer, 200, 'transit');
    const inTransit = await api('GET', '/inventory/summary', undefined, admin);
    assert.equal(inTransit.totals.inTransitQuantity, 40); assert.equal(inTransit.totals.reservedQuantity, 0);
    await api('PATCH', '/shelters/SH-HTTP-A/requirements', { version: 1, requirements: [{ resourceType: 'BLANKET', requiredQuantity: 0 }] }, manager);
    const reviews = await api('GET', '/deliveries/review-required?limit=100', undefined, admin); assert.equal(reviews.items[0].id, d.id);
    const alternatives = await api('GET', `/deliveries/${d.id}/alternatives?limit=100`, undefined, volunteer); assert.equal(alternatives.items[0].id, 'SH-HTTP-B');
    const old = d;
    d = await api('POST', `/deliveries/${d.id}/reassign`, body(d, { allocationVersion: 3, shelterId: 'SH-HTTP-B', requirementVersion: 1, reason: 'NGO approved revised destination' }), admin, 200, 'reroute');
    assert.equal(d.destinationRevision, 2); assert.equal(d.originalShelterId, 'SH-HTTP-A');
    assert.deepEqual(await api('GET', '/inventory/summary', undefined, admin), inTransit);
    await api('POST', `/deliveries/${d.id}/complete`, body(old, { confirm: true }), admin, 409);
    d = await api('POST', `/deliveries/${d.id}/complete`, body(d), volunteer, 200, 'complete-request');
    const completeBody = body(d, { confirm: true }); d = await api('POST', `/deliveries/${d.id}/complete`, completeBody, manager, 200, 'complete-confirm');
    assert.equal(d.status, 'DELIVERED'); assert.deepEqual(await api('POST', `/deliveries/${d.id}/complete`, completeBody, manager, 200, 'complete-confirm'), d);
    assert.equal((await api('GET', '/shelters/SH-HTTP-A', undefined, admin)).received, 0);
    assert.equal((await api('GET', '/shelters/SH-HTTP-B', undefined, manager)).received, 40);
    profile = await api('GET', '/volunteers/me', undefined, volunteer); assert.equal(profile.completedDeliveryCount, 1); assert.equal(profile.activeDeliveryId, null);
    assert.ok((await api('GET', '/volunteers/me/history?limit=100', undefined, volunteer)).items.length > 0);
    const history = await api('GET', `/deliveries/${d.id}/history?limit=100`, undefined, volunteer); assert.ok(history.items.some((h) => h.event === 'DELIVERY_REASSIGNED'));
    const second = await allocation(20, 2); let returned = await api('GET', `/deliveries/${second.deliveryId}`, undefined, volunteer);
    returned = await api('POST', `/deliveries/${returned.id}/claim`, body(returned), volunteer);
    returned = await api('POST', `/deliveries/${returned.id}/pickup`, body(returned), volunteer);
    returned = await api('POST', `/deliveries/${returned.id}/pickup`, body(returned, { confirm: true }), admin);
    returned = await api('POST', `/deliveries/${returned.id}/fail`, body(returned, { reason: 'Fictional blocked road' }), volunteer, 200, 'fail');
    const failed = await api('GET', '/inventory/summary', undefined, admin); assert.equal(failed.totals.inTransitQuantity, 20); assert.equal(failed.totals.availableQuantity, 40);
    returned = await api('POST', `/deliveries/${returned.id}/return`, body(returned), volunteer, 200, 'return-request');
    returned = await api('POST', `/deliveries/${returned.id}/return`, body(returned, { confirm: true }), admin, 200, 'return-confirm'); assert.equal(returned.status, 'RETURNED');
    const final = await api('GET', '/inventory/summary', undefined, admin), t = final.totals;
    assert.equal(t.availableQuantity, 60); assert.equal(t.distributedQuantity, 40); assert.equal(t.inTransitQuantity, 0); assert.equal(t.reservedQuantity, 0);
    assert.equal(t.totalReceivedQuantity, t.availableQuantity + t.reservedQuantity + t.inTransitQuantity + t.distributedQuantity);
    const movement = await api('GET', `/inventory/transactions?deliveryId=${d.id}&limit=100`, undefined, admin);
    assert.deepEqual(movement.items.map((m) => m.movementType).sort(), ['DELIVERED', 'PICKED_UP']);
    console.log(JSON.stringify({ status: 'passed', httpRequestsChecked: checked, completedQuantity: 40, returnedQuantity: 20,
      finalAvailable: 60, finalDistributed: 40, reroutingChangedStock: false, conservationVerified: true,
      retainedIsolatedTable: table, bindAddress: address.address, port: address.port }, null, 2));
  } finally {
    if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); } client.destroy();
  }
}
main().catch((error) => { console.error(error instanceof Error ? error.message : 'Delivery HTTP smoke failed'); process.exitCode = 1; });
