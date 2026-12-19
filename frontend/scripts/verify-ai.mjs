// Adapted from the inspected backend Phase 09 smoke: only fresh isolated local tables are mutated.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
const require = createRequire(path.join(process.env.WARMGRID_BACKEND_REFERENCE??path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../backend'),'package.json'));
const { loadEnvironment } = require('./dist/config/env.js');
const { localConfiguration, waitForDatabase } = require('./dist/database/local.js');
const { createDynamoDBDocumentClient } = require('./dist/config/dynamodb.js');
const { setupTable } = require('./dist/database/table.js');
const { seedDemoData } = require('./dist/database/seed.js');
const { seedAuthDemoUsers } = require('./dist/database/auth-demo.js');
const { seedDemoManagerAssignment } = require('./dist/database/management-demo.js');
const { createRepositories } = require('./dist/repositories/index.js');
const { resourceTypeSchema } = require('./dist/models/entities.js');
const { requestFingerprint } = require('./dist/services/donation-service.js');
const { createApp } = require('./dist/app.js');
async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('AI smoke is local only');
  const local = localConfiguration({ ...process.env, AUTH_MODE: 'disabled', LOCAL_DEMO_AUTH_ENABLED: 'false', DEMO_TOKEN_SIGNING_KEY: undefined,
    DYNAMODB_ENDPOINT: 'http://127.0.0.1:8001' });
  const engine = process.env.AI_ENGINE_URL ?? 'http://127.0.0.1:8002';
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(engine).hostname)) throw new Error('AI smoke requires a loopback engine');
  const capabilities = await fetch(`${engine}/api/v1/ai/capabilities`).then(r => r.json());
  assert.equal(capabilities.data.bedrockEnabled, false, 'Bedrock must be disabled before any smoke requests');
  const spec = await fetch(`${engine}/openapi.json`).then(r => r.json());
  assert.ok(spec.paths['/api/v1/simulation/run']);
  const table = `warmgrid-test-http-ai-${randomUUID()}`;
  console.log(`AI smoke isolated table: ${table}`);
  assert.ok(table.startsWith('warmgrid-test-'));
  const config = loadEnvironment({ ...process.env, NODE_ENV: 'development', AUTH_MODE: 'demo', LOCAL_DEMO_AUTH_ENABLED: 'true',
    DEMO_TOKEN_SIGNING_KEY: randomBytes(32).toString('base64'), AUTH_REQUIRED_SCOPES: '', LOG_LEVEL: 'silent',
    AUTH_RATE_LIMIT_PER_MINUTE: '6000', AI_RATE_LIMIT_PER_MINUTE: '300', DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: '100',
    AI_ENGINE_ENABLED: 'true', AI_ENGINE_URL: engine, AI_ENGINE_TIMEOUT_MS: '60000', AI_ENGINE_MAX_RETRIES: '0',
    DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT, DYNAMODB_TABLE_NAME: table });
  const client = createDynamoDBDocumentClient(config), repos = createRepositories(client, table, 'NGO-DEMO-001');
  let server; let checked = 0;
  const evidence = {};
  try {
    await waitForDatabase(client, 3); await setupTable(client, table); await seedDemoData(client, table); await seedAuthDemoUsers(client, table);
    await seedDemoManagerAssignment(client, config);
    // Fictional production-shaped fixtures exercise the engine's conversion gate.
    // The normal demo dataset retains isDemo=true and remains planning-only.
    for (const s of await repos.shelters.all()) await repos.shelters.replace({ ...s, isDemo: false, maxCapacity: s.people + 100, currentOccupancy: s.people,
      vulnerablePopulation: Math.min(20, s.people), requirementVersion: 1,
      requirements: resourceTypeSchema.options.map(resourceType => ({ resourceType, requiredQuantity: resourceType === 'BLANKET' ? s.needed : 0, availableQuantity: resourceType === 'BLANKET' ? s.received : 0 })) }, s.version);
    for (const c of await repos.collectionCentres.all()) await repos.collectionCentres.replace({ ...c, isDemo: false }, c.version);
    for (const i of await repos.inventory.all()) await repos.inventory.replace({ ...i, isDemo: false }, i.version);
    for (const d of await repos.deliveries.all()) if (['Pending', 'In transit'].includes(d.status)) await repos.deliveries.replace({ ...d, expectedArrivalAt: new Date(Date.now() + 3600000).toISOString() }, d.version);
    const read = async () => ({ shelters: await repos.shelters.all(), inventory: await repos.inventory.all(), allocations: await repos.allocations.all(), deliveries: await repos.deliveries.all() });
    const initial = await read(), fingerprint = requestFingerprint(initial);
    server = createApp(config).listen(0, '127.0.0.1'); await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    async function api(method, path, body, token, expected = 200, key) {
      const response = await fetch(`${base}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(key ? { 'Idempotency-Key': key } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(180000) });
      const payload = await response.json(); assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(payload)}`); checked++;
      return payload.data;
    }
    const admin = (await api('POST', '/auth/demo-login', { identityId: 'ngo-admin' })).accessToken;
    const manager = (await api('POST', '/auth/demo-login', { identityId: 'shelter-manager' })).accessToken;
    const donor = (await api('POST', '/auth/demo-login', { identityId: 'donor' })).accessToken;
    await api('GET', '/ai/health', undefined, undefined, 401); await api('GET', '/ai/health', undefined, donor, 403);
    evidence.health = await api('GET', '/ai/health', undefined, admin); assert.equal(evidence.health.available, true);
    evidence.capabilities = await api('GET', '/ai/capabilities', undefined, admin);
    evidence.weather = await api('GET', '/ai/weather/shelters/SH-101', undefined, admin);
    evidence.weatherBatch = await api('POST', '/ai/weather/batch', { shelterIds: ['SH-101', 'SH-102'] }, admin);
    evidence.risk = await api('GET', '/ai/risk/shelters/SH-101', undefined, admin);
    await api('POST', '/ai/risk/batch', { shelterIds: ['SH-101', 'SH-102'] }, admin);
    evidence.ranking = await api('GET', '/ai/risk/ranking', undefined, admin);
    const ranked = evidence.ranking.result.ranked;
    for (let i = 1; i < ranked.length; i++) assert.ok(ranked[i - 1].assessment.riskScore >= ranked[i].assessment.riskScore);
    evidence.demand = await api('GET', '/ai/demand/shelters/SH-101', undefined, admin);
    const blankets = evidence.demand.result.resources.find(r => r.resourceType === 'BLANKET');
    assert.equal(blankets.confirmedIncoming, 80); assert.equal(blankets.currentNetDemand, 100);
    await api('POST', '/ai/demand/batch', { shelterIds: ['SH-101', 'SH-102'], forecastHours: 24 }, admin);
    await api('GET', '/ai/demand/summary', undefined, admin);
    await api('GET', '/ai/risk/shelters/SH-105', undefined, manager);
    await api('GET', '/ai/risk/shelters/SH-101', undefined, manager, 404);
    await api('POST', '/ai/risk/batch', { shelterIds: ['SH-105', 'FOREIGN'] }, manager, 404);
    evidence.allocation = await api('POST', '/ai/allocation/recommend', { resourceTypes: ['BLANKET'] }, admin);
    await api('POST', '/ai/allocation/compare', { options: [{ demandMode: 'CURRENT' }, { demandMode: 'PROJECTED' }] }, admin);
    const modifications = [
      { type: 'TEMPERATURE_CHANGE', temperatureDeltaCelsius: -5 }, { type: 'ADDITIONAL_DONATION', centreId: 'CC-1', resourceType: 'BLANKET', quantity: 20 },
      { type: 'INVENTORY_REDUCTION', centreId: 'CC-1', resourceType: 'BLANKET', quantity: 10 }, { type: 'OCCUPANCY_CHANGE', shelterId: 'SH-101', occupancyDelta: 10 },
      { type: 'REQUIREMENT_CHANGE', shelterId: 'SH-101', resourceType: 'BLANKET', newRequiredQuantity: 190 },
      { type: 'COLLECTION_CENTRE_UNAVAILABLE', centreId: 'CC-3' }, { type: 'DELIVERY_DELAY', allocationId: 'AL-1', newExpectedArrivalAt: new Date(Date.now() + 172800000).toISOString() },
    ];
    const scenarios = modifications.map((m, i) => ({ id: `SC-${i}`, name: `Fictional ${m.type}`, type: m.type, modifications: [m] }));
    scenarios.push({ id: 'SC-COMBINED', name: 'Fictional combined scenario', type: 'COMBINED_SCENARIO', modifications: modifications.slice(0, 2) });
    for (const scenario of scenarios) { console.log(`Live scenario: ${scenario.type}`); const r = await api('POST', '/ai/simulations/run', { scenario }, admin); assert.equal(r.result.simulationOnly, true); }
    evidence.simulation = await api('POST', '/ai/simulations/compare', { scenarios: scenarios.slice(0, 2) }, admin);
    evidence.reallocation = await api('POST', '/ai/reallocation/recommend', { deliveryId: 'DL-1' }, admin);
    assert.equal(evidence.reallocation.result.quantity, 80); assert.equal(evidence.reallocation.result.grantsExecutionPermission, false);
    await api('POST', '/ai/reallocation/compare', { deliveryIds: ['DL-1', 'DL-2'] }, admin);
    for (const feature of ['risk', 'demand']) await api('POST', `/ai/explain/${feature}`, { shelterId: 'SH-101' }, admin);
    await api('POST', '/ai/explain/allocation', {}, admin); await api('POST', '/ai/explain/reallocation', { deliveryId: 'DL-1' }, admin);
    for (const language of ['en', 'hi', 'hinglish']) { const r = await api('POST', '/ai/assistant/chat', { question: 'Which shelter needs blankets?', language }, admin);
      assert.equal(r.result.generationMode, 'DETERMINISTIC_FALLBACK'); assert.equal(r.result.providerExecution, 'NOT_CALLED'); evidence[`assistant-${language}`] = r; }
    const scoped = await api('POST', '/ai/assistant/chat', { question: 'Which shelter needs blankets?' }, manager);
    assert.ok(scoped.result.facts.every(f => f.subjectId === 'SH-105')); assert.equal(scoped.result.inventoryGrounding, undefined);
    assert.equal(requestFingerprint(await read()), fingerprint, 'All analysis must be read-only');
    const fresh = await api('POST', '/ai/allocation/recommend', {}, admin);
    mkdirSync('.verification', { recursive: true }); writeFileSync('.verification/phase115-live-evidence.json', JSON.stringify({ ...evidence, fresh }, null, 2));
    const line = fresh.result.recommendations.find(r => r.canCreateProposal);
    if (!line) {
      assert.ok(fresh.result.planningOnly || fresh.result.manualReview.length || fresh.result.resourceSummaries.every(s => s.totalRecommendedAllocation === 0));
      console.log(JSON.stringify({ status: 'passed_with_no_actionable_recommendation', httpRequestsChecked: checked, realFastAPI: true,
        liveWeather: evidence.weather.result.source, weatherStale: evidence.weather.result.isStale, deterministicFallback: true, liveBedrock: false,
        allEightScenarios: true, analysisImmutable: true, proposalConversion: 'NOT_EXECUTED_NO_ELIGIBLE_LIVE_RECOMMENDATION',
        createdProposals: 0, retainedIsolatedTable: table }, null, 2));
      return;
    }
    assert.ok(fresh.result.recommendations.some(r => r.fairShareContribution > 0), 'Engine fair-share pass is preserved');
    const input = { recommendationRef: line.recommendationRef };
    const proposed = await Promise.all(Array.from({ length: 4 }, () => api('POST', '/ai/allocation/create-proposal', input, admin, 201, line.proposalKey)));
    assert.equal(new Set(proposed.map(p => p.id)).size, 1); assert.equal(proposed[0].status, 'PROPOSED'); assert.equal(proposed[0].recommendationSource, 'AI');
    evidence.proposal = proposed[0];
    assert.deepEqual((await read()).inventory, initial.inventory); assert.deepEqual((await read()).deliveries, initial.deliveries);
    const stale = fresh.result.recommendations.find(r => r.canCreateProposal && r.proposalKey !== line.proposalKey);
    if (stale) { const s = await repos.shelters.get(stale.shelterId); await repos.shelters.replace({ ...s, temp: s.temp + 1 }, s.version);
      await api('POST', '/ai/allocation/create-proposal', { recommendationRef: stale.recommendationRef }, admin, 409, stale.proposalKey); }
    mkdirSync('.verification', { recursive: true }); writeFileSync('.verification/phase115-live-evidence.json', JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify({ status: 'passed', httpRequestsChecked: checked, realFastAPI: true, liveWeather: evidence.weather.result.source,
      weatherStale: evidence.weather.result.isStale, deterministicFallback: true, liveBedrock: false, allEightScenarios: true,
      analysisImmutable: true, concurrentProposalCount: 4, createdProposals: 1, proposalStockUnchanged: true, retainedIsolatedTable: table }, null, 2));
  } finally { if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } client.destroy(); }
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'AI HTTP smoke failed'); process.exitCode = 1; });
