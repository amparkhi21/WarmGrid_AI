import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApiClient } from '../src/api/client.ts';
import { createServices } from '../src/services/index.ts';

// All transports here are mocked. This does not execute authenticated operations.
const config = { mode: 'api', apiBaseUrl: 'http://127.0.0.1:5000/api/v1', requestTimeoutMs: 1000 };
const options = { idempotencyKey: 'intent-1', requestId: 'request-1' };
const cases = [
  ['auth', 'me', [], 'GET', '/auth/me'], ['auth', 'permissions', [], 'GET', '/auth/permissions'], ['auth', 'demoLogin', ['ngo-admin'], 'POST', '/auth/demo-login'],
  ['dashboard', 'get', [], 'GET', '/dashboard'], ['dashboard', 'activity', [], 'GET', '/dashboard/activity'], ['dashboard', 'intelligence', [], 'GET', '/dashboard/ai'],
  ['shelters', 'list', [], 'GET', '/shelters'], ['shelters', 'get', ['SH-1'], 'GET', '/shelters/SH-1'], ['shelters', 'shortages', ['SH-1'], 'GET', '/shelters/SH-1/shortages'],
  ['shelters', 'create', [{}], 'POST', '/shelters'], ['shelters', 'update', ['SH-1', { version: 1 }], 'PATCH', '/shelters/SH-1'], ['shelters', 'updateRequirements', ['SH-1', { version: 1, requirements: [] }], 'PATCH', '/shelters/SH-1/requirements'],
  ['collectionCentres', 'list', [], 'GET', '/collection-centres'], ['collectionCentres', 'eligible', [], 'GET', '/collection-centres/eligible'], ['collectionCentres', 'get', ['CC-1'], 'GET', '/collection-centres/CC-1'], ['collectionCentres', 'inventory', ['CC-1'], 'GET', '/collection-centres/CC-1/inventory'], ['collectionCentres', 'create', [{}], 'POST', '/collection-centres'], ['collectionCentres', 'update', ['CC-1', { version: 1 }], 'PATCH', '/collection-centres/CC-1'],
  ['donations', 'list', [], 'GET', '/donations'], ['donations', 'get', ['DN-1'], 'GET', '/donations/DN-1'], ['donations', 'create', [{ quantity: 1 }, options], 'POST', '/donations'], ['donations', 'receive', ['DN-1', options], 'POST', '/donations/DN-1/receive'], ['donations', 'cancel', ['DN-1'], 'POST', '/donations/DN-1/cancel'],
  ['inventory', 'list', [], 'GET', '/inventory'], ['inventory', 'summary', [], 'GET', '/inventory/summary'], ['inventory', 'lowStock', [], 'GET', '/inventory/low-stock'], ['inventory', 'transactions', [], 'GET', '/inventory/transactions'],
  ['allocations', 'list', [], 'GET', '/allocations'], ['allocations', 'reviewRequired', [], 'GET', '/allocations/review-required'], ['allocations', 'get', ['AL-1'], 'GET', '/allocations/AL-1'], ['allocations', 'validate', ['AL-1'], 'GET', '/allocations/AL-1/validate'], ['allocations', 'propose', [{ quantity: 1 }, options], 'POST', '/allocations'], ['allocations', 'approve', ['AL-1', { version: 1, requirementVersion: 1 }, options], 'POST', '/allocations/AL-1/approve'], ['allocations', 'reject', ['AL-1', { version: 1, reason: 'Review' }, options], 'POST', '/allocations/AL-1/reject'], ['allocations', 'cancel', ['AL-1', { version: 1, reason: 'Review' }, options], 'POST', '/allocations/AL-1/cancel'],
  ['volunteers', 'list', [], 'GET', '/volunteers'], ['volunteers', 'me', [], 'GET', '/volunteers/me'], ['volunteers', 'get', ['VL-1'], 'GET', '/volunteers/VL-1'], ['volunteers', 'deliveries', [], 'GET', '/volunteers/me/deliveries'], ['volunteers', 'history', [], 'GET', '/volunteers/me/history'], ['volunteers', 'setAvailability', [{ version: 1, availability: 'OFFLINE' }, options], 'PATCH', '/volunteers/me/availability'],
  ['deliveries', 'list', [], 'GET', '/deliveries'], ['deliveries', 'available', [], 'GET', '/deliveries/available'], ['deliveries', 'reviewRequired', [], 'GET', '/deliveries/review-required'], ['deliveries', 'get', ['DL-1'], 'GET', '/deliveries/DL-1'], ['deliveries', 'history', ['DL-1'], 'GET', '/deliveries/DL-1/history'], ['deliveries', 'alternatives', ['DL-1'], 'GET', '/deliveries/DL-1/alternatives'],
  ...['claim', 'unclaim', 'pickup', 'start-transit', 'complete', 'fail', 'return', 'reassign'].map(action => ['deliveries', 'perform', ['DL-1', action, { version: 1, destinationRevision: 1 }, options], 'POST', '/deliveries/DL-1/' + action]),
  ...['overview', 'inventory', 'donations', 'deliveries', 'shelters', 'impact', 'trends'].map(section => ['analytics', 'get', [section], 'GET', '/analytics/' + section]),
  ['alerts', 'list', [], 'GET', '/alerts'], ['alerts', 'summary', [], 'GET', '/alerts/summary'],
  ['ai', 'health', [], 'GET', '/ai/health'], ['ai', 'capabilities', [], 'GET', '/ai/capabilities'], ['ai', 'weather', ['SH-1'], 'GET', '/ai/weather/shelters/SH-1'], ['ai', 'weatherBatch', [{ shelterIds: ['SH-1'] }], 'POST', '/ai/weather/batch'],
  ['ai', 'risk', ['SH-1'], 'GET', '/ai/risk/shelters/SH-1'], ['ai', 'riskBatch', [{ shelterIds: ['SH-1'] }], 'POST', '/ai/risk/batch'], ['ai', 'riskRanking', [], 'GET', '/ai/risk/ranking'],
  ['ai', 'demand', ['SH-1'], 'GET', '/ai/demand/shelters/SH-1'], ['ai', 'demandBatch', [{ shelterIds: ['SH-1'] }], 'POST', '/ai/demand/batch'], ['ai', 'demandSummary', [], 'GET', '/ai/demand/summary'],
  ['ai', 'recommendAllocation', [{}], 'POST', '/ai/allocation/recommend'], ['ai', 'compareAllocation', [{ options: [{}, {}] }], 'POST', '/ai/allocation/compare'], ['ai', 'runSimulation', [{ scenario: {} }], 'POST', '/ai/simulations/run'], ['ai', 'compareSimulations', [{ scenarios: [] }], 'POST', '/ai/simulations/compare'], ['ai', 'recommendReallocation', [{ deliveryId: 'DL-1' }], 'POST', '/ai/reallocation/recommend'], ['ai', 'compareReallocation', [{ deliveryIds: ['DL-1'] }], 'POST', '/ai/reallocation/compare'],
  ['ai', 'explainRisk', [{ shelterId: 'SH-1' }], 'POST', '/ai/explain/risk'], ['ai', 'explainDemand', [{ shelterId: 'SH-1' }], 'POST', '/ai/explain/demand'], ['ai', 'explainAllocation', [{}], 'POST', '/ai/explain/allocation'], ['ai', 'explainReallocation', [{ deliveryId: 'DL-1' }], 'POST', '/ai/explain/reallocation'], ['ai', 'chat', [{ question: 'Need?' }], 'POST', '/ai/assistant/chat'], ['ai', 'createProposal', [{ recommendationRef: 'fresh-reference' }, options], 'POST', '/ai/allocation/create-proposal'],
];
for (const [group, method, args, expectedMethod, expectedPath] of cases) test(`maps ${expectedMethod} ${expectedPath}`, async () => {
  const calls = [];
  const services = createServices(createApiClient(config, { fetch: async (url, init) => {
    calls.push({ url, init }); return new Response(JSON.stringify({ success: true, message: 'Fixture', data: { warnings: ['PARTIAL'], value: null } }));
  } }));
  const result = await services[group][method](...args);
  assert.equal(calls.length, 1); assert.equal(calls[0].url.pathname, '/api/v1' + expectedPath); assert.equal(calls[0].init.method, expectedMethod);
  assert.deepEqual(result.data, { warnings: ['PARTIAL'], value: null });
});
test('versioned business bodies and operation keys are transmitted unchanged', async () => {
  const body = { version: 3, destinationRevision: 2, allocationVersion: 4, shelterId: 'SH-2', requirementVersion: 5, reason: 'Reviewed' };
  const services = createServices(createApiClient(config, { fetch: async (_, init) => {
    assert.deepEqual(JSON.parse(init.body), body); assert.equal(init.headers.get('Idempotency-Key'), 'intent-1');
    return new Response(JSON.stringify({ success: true, message: 'Fixture', data: {} }));
  } }));
  await services.deliveries.perform('DL-1', 'reassign', body, options);
});
test('service construction sends no requests', () => {
  createServices(createApiClient(config, { fetch: () => { assert.fail('unexpected request'); } }));
});
test('resource identifiers cannot introduce a new path', () => {
  const services = createServices(createApiClient(config));
  assert.throws(() => services.shelters.get('../auth'), /identifier/);
});
test('resource identifiers preserve the backend 128-character boundary', async () => {
  const services = createServices(createApiClient(config, { fetch: async () => new Response(JSON.stringify({ success: true, message: 'Fixture', data: {} })) }));
  await services.shelters.get('S'.repeat(128));
  assert.throws(() => services.shelters.get('S'.repeat(129)), /identifier/);
});
