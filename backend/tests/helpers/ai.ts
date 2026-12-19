import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import { createApp } from '../../src/app';
import { AIEngineClient } from '../../src/integrations/ai/client';
import { RecommendationSigner } from '../../src/integrations/ai/recommendation';
import type { EntityType } from '../../src/models/entities';
import type { AISnapshotStore } from '../../src/services/ai-snapshot';
import { AISnapshotBuilder, workFingerprint } from '../../src/services/ai-snapshot';
import { AIService } from '../../src/services/ai-service';
import { allocationFixture } from './allocations';
import { cognitoConfig } from './auth';
export const aiExamples = JSON.parse(readFileSync('tests/fixtures/ai-engine.json', 'utf8'));
export function aiFixture(overrides: NodeJS.ProcessEnv = {}) {
  const base = allocationFixture(), config = cognitoConfig({ AI_ENGINE_ENABLED: 'true', AUTH_RATE_LIMIT_PER_MINUTE: '6000', AI_RATE_LIMIT_PER_MINUTE: '300', ...overrides });
  base.set('Shelter', { ...base.get('Shelter', 'SH-ALLOCATION')!, assignedManagerId: null });
  const factory = (org: string): AISnapshotStore => ({ repo<K extends EntityType>(type: K) { return {
    get: async id => base.get(type, id, org), all: async () => base.all(org, type),
    list: async (options = {}) => { const rows = base.all(org, type).filter(r => !options.cursor || r.id > options.cursor), items = rows.slice(0, options.limit ?? 100);
      return { items, ...(rows.length > items.length ? { cursor: items.at(-1)!.id } : {}) }; },
  }; } });
  const snapshots = new AISnapshotBuilder(config, factory);
  const http = vi.fn<typeof fetch>(async (url, init) => {
    const path = new URL(String(url)).pathname;
    const input = init?.body ? JSON.parse(String(init.body)) : {};
    const risk = (s: { id: string; name: string; organizationId: string }) => ({ ...structuredClone(aiExamples.risk), shelterId: s.id, shelterName: s.name, organizationId: s.organizationId });
    const demand = (s: { id: string; name: string; organizationId: string }) => ({ ...structuredClone(aiExamples.demand), shelterId: s.id, organizationId: s.organizationId, riskContext: risk(s) });
    let data;
    if (path.endsWith('/health')) data = { service: 'warmgrid-ai-engine', status: 'healthy', version: '1.0.0' };
    else if (path.endsWith('/capabilities')) data = structuredClone(aiExamples.capabilities);
    else if (path.endsWith('/risk/assess')) data = risk(input.shelter);
    else if (path.endsWith('/risk/batch')) data = { results: input.shelters.map(risk), scoredCount: input.shelters.length, unscoredCount: 0, manualReviewCount: 0, partial: false };
    else if (path.endsWith('/demand/estimate')) data = demand(input.shelter);
    else if (path.endsWith('/demand/batch')) data = { results: input.shelters.map(demand), estimatedCount: input.shelters.length, incompleteCount: 0, partial: false };
    else if (path.endsWith('/allocation/batch')) data = structuredClone(aiExamples.allocation);
    else if (path.endsWith('/weather/forecast') || path.endsWith('/weather/current')) { data = structuredClone(aiExamples.weather); data.expiresAt = new Date(Date.now() + 60000).toISOString(); data.isStale = false; }
    else if (path.endsWith('/ai/assistant') || path.includes('/ai/explain/')) {
      data = structuredClone(aiExamples.assistant); const ids: string[] = (input.context.demands ?? input.context.risks ?? []).map((r: { shelterId: string }) => r.shelterId);
      data.facts = data.facts.map((f: object) => ({ ...f, subjectId: ids[0] ?? 'SH-101' })); data.summary = 'Scoped calculation'; data.keyFindings = []; data.recommendations = []; data.language = input.language;
    } else throw new Error(`Unmocked AI route: ${path}`);
    return Response.json({ success: true, message: 'Mocked dependency', data });
  });
  const client = new AIEngineClient(config, http), service = new AIService(config, { client, snapshots, allocations: base.service });
  const signer = new RecommendationSigner(config);
  const reference = async (changes: Record<string, unknown> = {}) => {
    const actor = await base.actor(), s = base.get('Shelter', 'SH-ALLOCATION')!, c = base.get('CollectionCentre', 'CC-ALLOCATION')!, i = base.get('Inventory', 'CC-ALLOCATION_BLANKET')!;
    return signer.issue(actor, { shelterId: s.id, collectionCentreId: c.id, resourceType: 'BLANKET', quantity: 50, priorityScore: 75, explanation: 'Verified test calculation',
      shelterVersion: s.version, centreVersion: c.version, inventoryVersion: i.version, requirementVersion: s.requirementVersion ?? s.version,
      workFingerprint: workFingerprint(base.all(actor.organizationId, 'Allocation'), base.all(actor.organizationId, 'Delivery'), s.id), ...changes });
  };
  return { ...base, config, snapshots, http, ai: service, reference,
    app: createApp(config, base.logger, base.serviceAuth, base.management, undefined, base.service, undefined, service) };
}
