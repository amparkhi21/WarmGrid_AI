// Explicit local verification: writes only a new isolated test table. AI is real.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { ScanCommand, type ScanCommandOutput } from '@aws-sdk/lib-dynamodb';
import request from 'supertest';
import { createApp } from '../src/app';
import { AuthService } from '../src/auth/service';
import { loadEnvironment } from '../src/config/env';
import { createDynamoDBDocumentClient } from '../src/config/dynamodb';
import { seedAuthDemoUsers } from '../src/database/auth-demo';
import { enrichDemoRisk } from '../src/database/demo-risk';
import { seedDemoManagerAssignment } from '../src/database/management-demo';
import { seedDemoData } from '../src/database/seed';
import { setupTable } from '../src/database/table';
import { IdentityRepository } from '../src/repositories/identity-repository';
import { EntityRepository } from '../src/repositories/entity-repository';
import { buildDemoData } from '../src/database/demo-data';
import { requestFingerprint } from '../src/services/donation-service';
import { AISnapshotBuilder } from '../src/services/ai-snapshot';

async function main() {
  const requireFresh = process.argv.includes('--require-fresh');
  if (process.argv.slice(2).some(a => a !== '--require-fresh')) throw new Error('Only --require-fresh is supported');
  const originalTable = process.env.DYNAMODB_TABLE_NAME ?? 'warmgrid-local';
  const config = loadEnvironment({ NODE_ENV: 'development', LOG_LEVEL: 'silent', AUTH_MODE: 'demo',
    LOCAL_DEMO_AUTH_ENABLED: 'true', DEMO_TOKEN_SIGNING_KEY: randomBytes(32).toString('base64'),
    AI_ENGINE_ENABLED: 'true', AI_ENGINE_URL: 'http://127.0.0.1:8002', AI_ENGINE_TIMEOUT_MS: '60000',
    AI_RECOMMENDATION_SIGNING_KEY: randomBytes(32).toString('base64'),
    DYNAMODB_ENDPOINT: 'http://127.0.0.1:8001', DYNAMODB_TABLE_NAME: `warmgrid-test-risk-live-${randomUUID()}` });
  const client = createDynamoDBDocumentClient(config);
  async function rows(table: string) {
    const records: Record<string, unknown>[] = []; let cursor: ScanCommandOutput['LastEvaluatedKey'];
    do { const page = await client.send(new ScanCommand({ TableName: table, ConsistentRead: true,
      ...(cursor ? { ExclusiveStartKey: cursor } : {}) })); records.push(...(page.Items ?? [])); cursor = page.LastEvaluatedKey;
    } while (cursor);
    return records.sort((a, b) => `${a.PK}:${a.SK}`.localeCompare(`${b.PK}:${b.SK}`));
  }
  const evidence: Record<string, unknown> = { generatedAt: new Date().toISOString(), table: config.DYNAMODB_TABLE_NAME, originalTable, actualFastAPI: true, requireFresh };
  let originalBefore: Record<string, unknown>[] | undefined;
  try {
    originalBefore = await rows(originalTable);
    await setupTable(client, config.DYNAMODB_TABLE_NAME); await seedDemoData(client, config.DYNAMODB_TABLE_NAME);
    await seedAuthDemoUsers(client, config.DYNAMODB_TABLE_NAME); await seedDemoManagerAssignment(client, config);
    const auth = new AuthService(config, { store: new IdentityRepository(client, config.DYNAMODB_TABLE_NAME) });
    const app = createApp(config, undefined, auth);
    const login = await request(app).post('/api/v1/auth/demo-login').send({ identityId: 'ngo-admin' });
    assert.equal(login.status, 200);
    const token: string = login.body.data.accessToken, actor = await auth.authenticate(token);
    async function get(path: string) {
      const res = await request(app).get(`/api/v1/${path}`).set('Authorization', `Bearer ${token}`);
      assert.equal(res.status, 200, JSON.stringify(res.body)); return res.body.data;
    }
    const capabilities = await get('ai/capabilities'); assert.equal(capabilities.bedrockEnabled, false);
    const incomplete = await get('ai/risk/shelters/SH-101');
    evidence.incompleteRisk = incomplete;
    assert.equal(incomplete.result.riskScore, null);
    for (const code of ['MISSING_CAPACITY', 'MISSING_VULNERABLE_POPULATION', 'MISSING_RESOURCE_REQUIREMENT']) {
      assert(incomplete.result.dataQuality.issues.some((issue: { code: string }) => issue.code === code));
    }
    const isolatedBefore = await rows(config.DYNAMODB_TABLE_NAME);
    const dry = await enrichDemoRisk(client, config); assert.equal(dry.changedCount, 5);
    assert.deepEqual(await rows(config.DYNAMODB_TABLE_NAME), isolatedBefore);
    const applied = await enrichDemoRisk(client, config, true); assert.equal(applied.changedCount, 5);
    const enriched = await rows(config.DYNAMODB_TABLE_NAME);
    assert.deepEqual(enriched.filter(r => r.entityType !== 'Shelter'), isolatedBefore.filter(r => r.entityType !== 'Shelter'));
    assert.equal((await enrichDemoRisk(client, config, true)).changedCount, 0);
    assert.deepEqual(await rows(config.DYNAMODB_TABLE_NAME), enriched);
    evidence.enrichment = { dryRunCount: dry.changedCount, appliedCount: applied.changedCount, replayCount: 0, businessRecordsPreserved: true };
    const snapshot = await new AISnapshotBuilder(config).build(actor, undefined, true);
    evidence.snapshot = { shelters: snapshot.shelters, incoming: snapshot.incoming, metadata: snapshot.metadata };
    const weather = await get('ai/weather/shelters/SH-101'); evidence.weather = weather;
    const risk = await get('ai/risk/shelters/SH-101'); evidence.risk = risk;
    const stale = risk.result.weather?.isStale || Date.parse(risk.result.weather?.expiresAt ?? '') <= Date.now();
    if (stale) { assert.equal(risk.result.provisional, true); assert.equal(risk.result.eligibleForRanking, false); }
    else assert.equal(typeof risk.result.riskScore, 'number');
    assert(!risk.result.dataQuality.issues.some((i: { code: string }) => i.code.startsWith('MISSING_')));
    const ranking = await get('ai/risk/ranking'); evidence.ranking = ranking;
    evidence.currentDemand = await get('ai/demand/summary?forecastHours=0');
    evidence.projectedDemand = await get('ai/demand/summary?forecastHours=24');
    const dashboard = await get('dashboard/ai?forecastHours=24'); evidence.dashboard = dashboard;
    if (!stale) assert(dashboard.result.risks.some((r: { riskScore: number | null }) => r.riskScore !== null));
    const recommendation = await request(app).post('/api/v1/ai/allocation/recommend').set('Authorization', `Bearer ${token}`)
      .send({ resourceTypes: ['BLANKET', 'JACKET', 'SWEATER', 'GLOVES', 'SOCKS', 'OTHER'], demandMode: 'CURRENT', forecastHours: 24 });
    assert.equal(recommendation.status, 200, JSON.stringify(recommendation.body));
    evidence.allocation = recommendation.body.data;
    const eligible = recommendation.body.data.result.recommendations.find((r: { canCreateProposal: boolean }) => r.canCreateProposal);
    if (eligible) {
      const unchangedStock = (await rows(config.DYNAMODB_TABLE_NAME)).filter(r => ['Inventory', 'Delivery', 'Donation', 'User', 'Volunteer'].includes(String(r.entityType)));
      const convert = () => request(app).post('/api/v1/ai/allocation/create-proposal').set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', eligible.proposalKey).send({ recommendationRef: eligible.recommendationRef });
      const proposal = await convert(), replay = await convert();
      assert.equal(proposal.status, 201, JSON.stringify(proposal.body)); assert.equal(proposal.body.data.status, 'PROPOSED');
      assert.deepEqual(replay.body.data, proposal.body.data);
      assert.deepEqual((await rows(config.DYNAMODB_TABLE_NAME)).filter(r => ['Inventory', 'Delivery', 'Donation', 'User', 'Volunteer'].includes(String(r.entityType))), unchangedStock);
      evidence.proposal = { status: proposal.status, allocationId: proposal.body.data.id, replayed: true, stockUnchanged: true };
    }
    if (stale) {
      assert.equal(risk.result.provisional, true); assert.equal(risk.result.eligibleForRanking, false);
      assert(!ranking.result.ranked.some((r: { assessment: { shelterId: string } }) => r.assessment.shelterId === 'SH-101'));
      evidence.staleSafeguardsVerified = true;
    }
    if (requireFresh) {
      assert.equal(risk.result.provisional, false, 'Live weather is stale or incomplete; do not bypass freshness safeguards');
      assert(ranking.result.ranked.length > 0);
      // Demo recommendations intentionally remain planning-only. Exercise the
      // operational path with separate fictional test entities in another new
      // table, never by promoting the five demo shelters or changing AI policy.
      assert.equal(recommendation.body.data.result.planningOnly, true);
      const operationalConfig = { ...config, DYNAMODB_TABLE_NAME: `warmgrid-test-risk-operational-${randomUUID()}` };
      await setupTable(client, operationalConfig.DYNAMODB_TABLE_NAME);
      const org = 'NGO-DEMO-001';
      const orgRecord = buildDemoData().find(r => r.type === 'Organization')!;
      assert(orgRecord.type === 'Organization');
      await new EntityRepository(client, operationalConfig.DYNAMODB_TABLE_NAME, org, 'Organization').create(orgRecord.entity);
      for (const record of buildDemoData()) if (record.type === 'User') {
        await new EntityRepository(client, operationalConfig.DYNAMODB_TABLE_NAME, org, 'User').create(record.entity);
      }
      await seedAuthDemoUsers(client, operationalConfig.DYNAMODB_TABLE_NAME);
      const now = new Date().toISOString(), common = { organizationId: org, version: 1, createdAt: now, updatedAt: now, isDemo: false };
      // isDemo=false is a fixture parameter for testing operational eligibility,
      // not a claim that this isolated, explicitly fictional data is real.
      await new EntityRepository(client, operationalConfig.DYNAMODB_TABLE_NAME, org, 'Shelter').create({ ...common,
        id: 'TEST-OP-SHELTER', name: 'Fictional operational-path test shelter', area: 'Fictional test site', status: 'ACTIVE',
        lat: 28.674, lng: 77.244, people: 50, currentOccupancy: 50, maxCapacity: 100, vulnerablePopulation: 10,
        needed: 100, received: 0, temp: 0, risk: 'Low', requirementVersion: 1,
        requirements: (['BLANKET', 'JACKET', 'SWEATER', 'GLOVES', 'SOCKS', 'OTHER'] as const).map(resourceType => ({
          resourceType, requiredQuantity: resourceType === 'BLANKET' ? 100 : 0, availableQuantity: 0 })) });
      await new EntityRepository(client, operationalConfig.DYNAMODB_TABLE_NAME, org, 'CollectionCentre').create({ ...common,
        id: 'TEST-OP-CENTRE', name: 'Fictional operational-path test centre', area: 'Fictional test site', status: 'ACTIVE', lat: 28.674, lng: 77.244 });
      await new EntityRepository(client, operationalConfig.DYNAMODB_TABLE_NAME, org, 'Inventory').create({ ...common,
        id: 'TEST-OP-CENTRE_BLANKET', collectionCentreId: 'TEST-OP-CENTRE', resourceType: 'BLANKET', status: 'ACTIVE',
        receivedQuantity: 100, availableQuantity: 100, reservedQuantity: 0, inTransitQuantity: 0, distributedQuantity: 0 });
      const operationalApp = createApp(operationalConfig);
      const opLogin = await request(operationalApp).post('/api/v1/auth/demo-login').send({ identityId: 'ngo-admin' });
      assert.equal(opLogin.status, 200);
      const opHeader = `Bearer ${opLogin.body.data.accessToken}`;
      const opRecommendation = await request(operationalApp).post('/api/v1/ai/allocation/recommend').set('Authorization', opHeader)
        .send({ resourceTypes: ['BLANKET'], demandMode: 'CURRENT', forecastHours: 24 });
      assert.equal(opRecommendation.status, 200, JSON.stringify(opRecommendation.body));
      evidence.operationalAllocation = { table: operationalConfig.DYNAMODB_TABLE_NAME, fictionalFixture: true, ...opRecommendation.body.data };
      const line = opRecommendation.body.data.result.recommendations.find((r: { canCreateProposal: boolean }) => r.canCreateProposal);
      assert(line, 'No operationally eligible recommendation; examine saved evidence');
      const immutableTypes = ['Inventory', 'Delivery', 'Donation', 'User', 'Volunteer'];
      const stockBefore = (await rows(operationalConfig.DYNAMODB_TABLE_NAME)).filter(r => immutableTypes.includes(String(r.entityType)));
      const convert = () => request(operationalApp).post('/api/v1/ai/allocation/create-proposal').set('Authorization', opHeader)
        .set('Idempotency-Key', line.proposalKey).send({ recommendationRef: line.recommendationRef });
      const converted = await convert(), replay = await convert();
      assert.equal(converted.status, 201, JSON.stringify(converted.body));
      assert.equal(converted.body.data.status, 'PROPOSED'); assert.deepEqual(replay.body.data, converted.body.data);
      assert.deepEqual((await rows(operationalConfig.DYNAMODB_TABLE_NAME)).filter(r => immutableTypes.includes(String(r.entityType))), stockBefore);
      evidence.proposal = { status: converted.status, allocationId: converted.body.data.id, quantity: converted.body.data.quantity,
        table: operationalConfig.DYNAMODB_TABLE_NAME, replayed: true, stockUnchanged: true };
    }
    evidence.passed = true;
  } finally {
    if (originalBefore) {
      const after = await rows(originalTable); assert.deepEqual(after, originalBefore, 'Original demo table changed');
      evidence.originalRecordsUnchanged = { count: after.length, fingerprint: requestFingerprint(after) };
    }
    mkdirSync('.tmp', { recursive: true });
    const path = `.tmp/phase11_5b-${requireFresh ? 'fresh' : 'live'}-evidence.json`;
    writeFileSync(path, JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify({ path, table: config.DYNAMODB_TABLE_NAME, passed: evidence.passed ?? false,
      proposal: evidence.proposal, preservation: evidence.originalRecordsUnchanged }, null, 2));
    client.destroy();
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
