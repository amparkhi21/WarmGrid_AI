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
const { seedDemoManagerAssignment } = require('../dist/database/management-demo.js');
const { IdentityRepository } = require('../dist/repositories/identity-repository.js');
const { ManagementRepository } = require('../dist/repositories/management-repository.js');
const { AuthService } = require('../dist/auth/service.js');
const { ManagementService } = require('../dist/services/management-service.js');
const { createApp } = require('../dist/app.js');

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('HTTP smoke tests are local only');
  const local = localConfiguration({ ...process.env, AUTH_MODE: 'disabled', LOCAL_DEMO_AUTH_ENABLED: 'false', DEMO_TOKEN_SIGNING_KEY: undefined,
    DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT ?? 'http://127.0.0.1:8001' });
  const table = `warmgrid-test-http-${randomUUID()}`;
  const config = loadEnvironment({ ...process.env, NODE_ENV: 'development', AUTH_MODE: 'demo', LOCAL_DEMO_AUTH_ENABLED: 'true',
    DEMO_TOKEN_SIGNING_KEY: randomBytes(32).toString('base64'), AUTH_REQUIRED_SCOPES: '', LOG_LEVEL: 'silent',
    AUTH_RATE_LIMIT_PER_MINUTE: '6000', DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: '100',
    DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT, DYNAMODB_TABLE_NAME: table });
  const client = createDynamoDBDocumentClient(config);
  let server;
  try {
    await waitForDatabase(client, 3); await setupTable(client, table); await seedDemoData(client, table);
    await seedAuthDemoUsers(client, table); await seedDemoManagerAssignment(client, config);
    const auth = new AuthService(config, { store: new IdentityRepository(client, table) });
    const service = new ManagementService(config, (org) => new ManagementRepository(client, table, org));
    server = createApp(config, undefined, auth, service).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.equal(address.address, '127.0.0.1');
    const base = `http://127.0.0.1:${address.port}/api/v1`;
    let checked = 0;
    async function api(method, path, body, token, expected = 200) {
      const response = await fetch(`${base}${path}`, { method,
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      assert.equal(response.status, expected, `${method} ${path} status`);
      const payload = await response.json(); assert.equal(payload.success, expected < 400);
      checked++; return payload.data;
    }
    assert.equal((await api('GET', '/health')).status, 'healthy');
    const login = await api('POST', '/auth/demo-login', { identityId: 'ngo-admin' });
    const admin = login.accessToken;
    const manager = (await api('POST', '/auth/demo-login', { identityId: 'shelter-manager' })).accessToken;
    const volunteer = (await api('POST', '/auth/demo-login', { identityId: 'volunteer' })).accessToken;
    const before = await api('GET', '/collection-centres/CC-1/inventory', undefined, admin);
    await api('GET', '/shelters', undefined, admin);
    assert.equal((await api('GET', '/shelters/SH-105', undefined, manager)).assignedManagerId, 'USR-MANAGER');
    const body = { id: 'SH-HTTP', name: 'Fictional HTTP Smoke Shelter', address: '10 Fiction Lane', city: 'Smoke City', state: 'Smoke State',
      lat: 28.6, lng: 77.2, maxCapacity: 100, currentOccupancy: 80, vulnerablePopulation: 10, assignedManagerId: 'USR-MANAGER',
      requirements: [{ resourceType: 'BLANKET', requiredQuantity: 100, availableQuantity: 10 }] };
    const created = await api('POST', '/shelters', body, admin, 201); assert.equal(created.version, 1);
    const updated = await api('PATCH', '/shelters/SH-HTTP', { version: 1, currentOccupancy: 125 }, admin); assert.equal(updated.overCapacity, true);
    await api('PATCH', '/shelters/SH-HTTP/requirements', { version: 2, requirements: [{ resourceType: 'BLANKET', requiredQuantity: 150 }] }, manager);
    const shortages = await api('GET', '/shelters/SH-HTTP/shortages', undefined, manager);
    assert.equal(shortages.resources[0].physicalShortage, 140); assert.equal(shortages.resources[0].netUnmetDemand, 140);
    await api('PATCH', '/shelters/SH-HTTP', { version: 3, address: '11 Fiction Lane' }, manager);
    await api('POST', '/shelters', body, admin, 200);
    await api('POST', '/collection-centres', { id: 'CC-HTTP', name: 'Fictional HTTP Centre', address: '20 Fiction Lane', city: 'Smoke City', state: 'Smoke State', lat: 28.6, lng: 77.2 }, admin, 201);
    await api('GET', '/collection-centres/CC-HTTP', undefined, admin);
    await api('PATCH', '/collection-centres/CC-HTTP', { version: 1, name: 'Updated Fictional HTTP Centre' }, admin);
    await api('GET', '/collection-centres', undefined, admin);
    const after = await api('GET', '/collection-centres/CC-1/inventory', undefined, admin); assert.deepEqual(after, before);
    await api('GET', '/shelters', undefined, undefined, 401);
    await api('GET', '/collection-centres', undefined, volunteer, 403);
    await api('PATCH', '/shelters/SH-101', { version: 1, status: 'INACTIVE' }, admin, 409);
    console.log(JSON.stringify({ status: 'passed', httpRequestsChecked: checked, inventoryUnchanged: true,
      bindAddress: address.address, port: address.port, retainedIsolatedTable: table }, null, 2));
  } finally {
    if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
    client.destroy();
  }
}
main().catch((error) => { console.error(error instanceof Error ? error.message : 'HTTP smoke test failed'); process.exitCode = 1; });
