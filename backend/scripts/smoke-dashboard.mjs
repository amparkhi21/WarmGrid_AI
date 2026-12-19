import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { ScanCommand } = require('@aws-sdk/lib-dynamodb');
const { loadEnvironment } = require('../dist/config/env.js');
const { localConfiguration, waitForDatabase } = require('../dist/database/local.js');
const { createDynamoDBDocumentClient } = require('../dist/config/dynamodb.js');
const { setupTable } = require('../dist/database/table.js');
const { seedDemoData } = require('../dist/database/seed.js');
const { seedAuthDemoUsers } = require('../dist/database/auth-demo.js');
const { seedDemoManagerAssignment } = require('../dist/database/management-demo.js');
const { createRepositories } = require('../dist/repositories/index.js');
const { requestFingerprint } = require('../dist/services/donation-service.js');
const { createApp } = require('../dist/app.js');
async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Dashboard smoke is local only');
  const local = localConfiguration({ ...process.env, AUTH_MODE: 'disabled', LOCAL_DEMO_AUTH_ENABLED: 'false', DEMO_TOKEN_SIGNING_KEY: undefined,
    AI_ENGINE_ENABLED: 'false', DYNAMODB_ENDPOINT: process.env.DYNAMODB_TEST_ENDPOINT ?? 'http://127.0.0.1:8001' });
  const engine = process.env.AI_ENGINE_URL ?? 'http://127.0.0.1:8002';
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(engine).hostname)) throw new Error('Live dashboard smoke requires a loopback AI engine');
  const capabilities = await fetch(`${engine}/api/v1/ai/capabilities`, { signal: AbortSignal.timeout(5000) }).then(r => r.json());
  assert.equal(capabilities.data.bedrockEnabled, false, 'Bedrock must remain disabled');
  const table = `warmgrid-test-http-dashboard-${randomUUID()}`; assert.ok(table.startsWith('warmgrid-test-'));
  const config = loadEnvironment({ ...process.env, NODE_ENV: 'development', AUTH_MODE: 'demo', LOCAL_DEMO_AUTH_ENABLED: 'true',
    DEMO_TOKEN_SIGNING_KEY: randomBytes(32).toString('base64'), AUTH_REQUIRED_SCOPES: '', LOG_LEVEL: 'silent', AUTH_RATE_LIMIT_PER_MINUTE: '6000',
    DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: '100', DASHBOARD_RATE_LIMIT_PER_MINUTE: '600', DASHBOARD_TIMEOUT_MS: '30000', DASHBOARD_AI_TIMEOUT_MS: '15000',
    AI_ENGINE_ENABLED: 'true', AI_ENGINE_URL: engine, AI_ENGINE_MAX_RETRIES: '0', DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT, DYNAMODB_TABLE_NAME: table });
  const client = createDynamoDBDocumentClient(config), repos = createRepositories(client, table, 'NGO-DEMO-001'), servers = [], times = [], samples = {};
  let checked = 0;
  const hash = async () => {
    const rows = []; let cursor;
    do { const page = await client.send(new ScanCommand({ TableName: table, ConsistentRead: true, ...(cursor ? { ExclusiveStartKey: cursor } : {}) })); rows.push(...page.Items ?? []); cursor = page.LastEvaluatedKey; } while (cursor);
    return requestFingerprint(rows.sort((a, b) => `${a.PK}/${a.SK}`.localeCompare(`${b.PK}/${b.SK}`)));
  };
  const listen = async c => { const server = createApp(c).listen(0, '127.0.0.1'); servers.push(server); await once(server, 'listening'); return `http://127.0.0.1:${server.address().port}/api/v1`; };
  try {
    await waitForDatabase(client, 3); await setupTable(client, table); await seedDemoData(client, table); await seedAuthDemoUsers(client, table); await seedDemoManagerAssignment(client, config);
    const donation = await repos.donations.get('DN-1'); await repos.donations.create({ ...donation, id: 'DN-DASH-SMOKE', donorId: 'USR-DONOR', donor: 'Fictional smoke donor', quantity: 7, status: 'PENDING' });
    const base = await listen(config);
    async function api(path, token, expected = 200, origin = base, loginBody) {
      const began = performance.now();
      const response = await fetch(`${origin}${path}`, { method: loginBody ? 'POST' : 'GET', headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(loginBody ? { 'Content-Type': 'application/json' } : {}) }, ...(loginBody ? { body: JSON.stringify(loginBody) } : {}), signal: AbortSignal.timeout(35000) });
      const payload = await response.json(); times.push(performance.now() - began); checked++;
      assert.equal(response.status, expected, `${path}: ${JSON.stringify(payload)}`); assert.equal(payload.success, expected < 400);
      return payload.data;
    }
    const tokens = {};
    for (const identityId of ['ngo-admin', 'shelter-manager', 'volunteer', 'donor']) tokens[identityId] = (await api('/auth/demo-login', undefined, 200, base, { identityId })).accessToken;
    await api('/dashboard', undefined, 401); await api('/analytics/overview', tokens.donor, 403);
    const before = await hash();
    for (const [role, file] of [['ngo-admin', 'admin'], ['shelter-manager', 'manager'], ['volunteer', 'volunteer'], ['donor', 'donor']]) samples[file] = await api('/dashboard', tokens[role]);
    assert.deepEqual(samples.admin.summary.inventory.totals, { received: 1270, available: 1060, reserved: 80, inTransit: 60, distributed: 70 });
    assert.deepEqual(samples.manager.records.items.map(s => s.id), ['SH-105']); assert.equal(samples.manager.summary.inventory, undefined);
    assert.deepEqual(samples.volunteer.records.items.map(d => d.deliveryId), ['DL-2']); assert.equal(samples.volunteer.records.items[0].custodyStatus, 'WITH_VOLUNTEER');
    assert.deepEqual(samples.donor.records.items.map(d => d.id), ['DN-DASH-SMOKE']); assert.equal(samples.donor.attribution, 'DONOR_TO_SHELTER_NOT_RECORDED');
    for (const section of ['overview', 'inventory', 'donations', 'deliveries', 'shelters', 'impact', 'trends']) samples[`analytics-${section}`] = await api(`/analytics/${section}`, tokens['ngo-admin']);
    const blanket = samples['analytics-impact'].result.resources.find(r => r.resourceType === 'BLANKET'); assert.equal(blanket.fulfilment.value, 12.96); assert.equal(blanket.outstandingDemand, 330);
    assert.equal(samples['analytics-impact'].result.averageDeliveryDuration.value, null);
    assert.equal(samples['analytics-trends'].result.historicalInventory.value, null);
    await api('/dashboard?shelterId=SH-101', tokens['shelter-manager'], 404); await api('/dashboard?shelterId=FOREIGN', tokens['shelter-manager'], 404);
    await api('/dashboard?organizationId=FOREIGN', tokens['ngo-admin'], 400); await api('/analytics/impact', tokens.volunteer, 403);
    await api('/analytics/trends?startDate=2026-12-10&endDate=2026-12-01', tokens['ngo-admin'], 400);
    const page = await api('/dashboard?limit=2', tokens['ngo-admin']); const next = await api(`/dashboard?limit=2&cursor=${page.records.nextCursor}`, tokens['ngo-admin']); assert.equal(next.records.items[0].id, 'SH-103');
    await api(`/dashboard?limit=2&cursor=${page.records.nextCursor}`, tokens['shelter-manager'], 400);
    samples.alerts = await api('/alerts?limit=100', tokens['ngo-admin']); samples['alerts-summary'] = await api('/alerts/summary', tokens['ngo-admin']); assert.equal(new Set(samples.alerts.items.map(a => a.id)).size, samples.alerts.items.length);
    await api('/alerts?severity=HIGH&category=OUT_OF_STOCK', tokens['ngo-admin']); samples.activity = await api('/dashboard/activity', tokens['ngo-admin']);
    for (const role of ['shelter-manager', 'volunteer', 'donor']) { const timeline = await api('/dashboard/activity', tokens[role]); assert.ok(!JSON.stringify(timeline).includes('actorUserId')); }
    samples.ai = await api('/dashboard/ai', tokens['ngo-admin']); assert.ok(['AVAILABLE', 'PARTIAL'].includes(samples.ai.result.availability), `Actual AI connectivity must succeed: ${samples.ai.result.availability}`);
    assert.equal(samples.ai.result.grantsExecutionPermission, false); assert.ok(samples.ai.result.demands.length > 0); samples['manager-ai'] = await api('/dashboard/ai', tokens['shelter-manager']); assert.ok(samples['manager-ai'].result.risks.every(r => r.shelterId === 'SH-105'));
    await api('/dashboard/ai', tokens.donor, 403); await api('/alerts?includeAI=true', tokens.volunteer, 403); await api('/alerts?includeAI=true', tokens['ngo-admin']);
    const offline = await listen({ ...config, AI_ENGINE_URL: 'http://127.0.0.1:1' }); samples['ai-unavailable'] = await api('/dashboard/ai', tokens['ngo-admin'], 200, offline); assert.equal(samples['ai-unavailable'].result.availability, 'UNAVAILABLE'); assert.equal(samples['ai-unavailable'].result.riskDistribution.Low, 0); await api('/dashboard', tokens['ngo-admin'], 200, offline);
    const disabled = await listen({ ...config, AI_ENGINE_ENABLED: false }); assert.equal((await api('/dashboard/ai', tokens['ngo-admin'], 200, disabled)).result.availability, 'DISABLED');
    await Promise.all(Array.from({ length: 4 }, () => api('/dashboard', tokens['ngo-admin']))); assert.equal(await hash(), before, 'No reporting request may change any table row');
    const sorted = [...times].sort((a, b) => a - b);
    const evidence = { status: 'passed', httpRequestsChecked: checked, realFastAPI: true, aiAvailability: samples.ai.result.availability, liveWeather: samples.ai.result.risks.some(r => r.weather?.source === 'OPEN_METEO'),
      allFourRoles: true, unavailableServiceVerified: true, disabledServiceVerified: true, databaseUnchanged: true, databaseHash: before, retainedIsolatedTable: table,
      latencyMs: { average: Math.round(times.reduce((a, b) => a + b, 0) / times.length), p95: Math.round(sorted[Math.floor(sorted.length * 0.95)]), max: Math.round(sorted.at(-1)) }, liveBedrock: false };
    mkdirSync('.tmp', { recursive: true }); writeFileSync('.tmp/phase10-dashboard-evidence.json', JSON.stringify({ evidence, samples }, null, 2)); console.log(JSON.stringify(evidence, null, 2));
  } finally { for (const server of servers) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } client.destroy(); }
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'Dashboard smoke failed'); process.exitCode = 1; });
