import { vi } from 'vitest';
import { createApp } from '../../src/app';
import type { EntityType } from '../../src/models/entities';
import type { DashboardStore } from '../../src/repositories/dashboard-repository';
import { DashboardDataLoader } from '../../src/services/dashboard-data';
import { DashboardService } from '../../src/services/dashboard-service';
import type { IntelligenceAI } from '../../src/services/dashboard-intelligence';
import type { DeliveryHistory } from '../../src/models/delivery-history';
import type { InventoryMovement } from '../../src/models/inventory-movement';
import { AppError } from '../../src/utils/app-error';
import { aiExamples } from './ai';
import { cognitoConfig } from './auth';
import { managementFixture } from './management';

export function dashboardFixture(overrides: NodeJS.ProcessEnv = {}) {
  const base = managementFixture(), config = cognitoConfig({ AUTH_RATE_LIMIT_PER_MINUTE: '6000', DASHBOARD_RATE_LIMIT_PER_MINUTE: '600', AI_ENGINE_ENABLED: 'true', ...overrides });
  const history: DeliveryHistory[] = [], movements: InventoryMovement[] = [];
  const reads = vi.fn(), assignments = new Map<string, string>();
  const factory = (org: string): DashboardStore => ({ repo<K extends EntityType>(type: K) { return {
    get: async id => base.get(type, id, org), all: async () => base.all(org, type),
    list: async (q = {}) => { reads(org, type, q); const rows = base.all(org, type).filter(r => !q.cursor || r.id > q.cursor), items = rows.slice(0, q.limit ?? 100);
      return { items, ...(rows.length > items.length ? { cursor: items.at(-1)!.id } : {}) }; },
  }; }, history: async (limit, cursor) => { const rows = history.filter(h => h.organizationId === org && (!cursor || h.eventId > cursor)).toSorted((a, b) => a.eventId.localeCompare(b.eventId)); const items = rows.slice(0, limit); return { items, ...(rows.length > items.length ? { cursor: items.at(-1)!.eventId } : {}) }; },
    movements: async (limit, cursor) => { const rows = movements.filter(m => m.organizationId === org && (!cursor || m.movementId > cursor)).toSorted((a, b) => a.movementId.localeCompare(b.movementId)); const items = rows.slice(0, limit); return { items, ...(rows.length > items.length ? { cursor: items.at(-1)!.movementId } : {}) }; }, assignment: async userId => assignments.get(userId) });
  const loader = new DashboardDataLoader(config, factory);
  const metadata = { generatedAt: new Date().toISOString(), readStartedAt: new Date().toISOString(), fingerprint: 'test', consistency: 'REVALIDATED_MULTI_READ' as const, transactional: false as const, completeness: 'COMPLETE_WITHIN_SCOPE' as const, dataCompleteness: 'PARTIAL' as const, sourceVersions: {}, warnings: [] };
  const risk = (id: string, org: string) => ({ ...structuredClone(aiExamples.risk), shelterId: id, organizationId: org, riskScore: id === 'SH-101' ? 90 : 40, riskLevel: id === 'SH-101' ? 'Critical' : 'Moderate',
    provisional: false, manualReviewRequired: false, dataQuality: { state: 'COMPLETE', issues: [] }, weather: { ...structuredClone(aiExamples.weather), isStale: false, currentTemperature: 3 }, calculatedAt: new Date().toISOString() });
  const ai = {
    risk: vi.fn<IntelligenceAI['risk']>(async (actor, ids) => {
      const selected = ids ?? base.all(actor.organizationId, 'Shelter').map(s => s.id);
      return { snapshot: metadata, result: { ranked: selected.toSorted((a, b) => (a === 'SH-101' ? -1 : b === 'SH-101' ? 1 : a.localeCompare(b))).map((id, i) => ({ position: i + 1, assessment: risk(id, actor.organizationId), rankingExplanation: 'Validated test ranking' })), manualReview: [], excluded: [], algorithmVersion: 'test-engine' } };
    }),
    demand: vi.fn<IntelligenceAI['demand']>(async (actor, ids) => ({ snapshot: metadata, result: {
      results: (ids ?? []).map(id => ({ ...structuredClone(aiExamples.demand), shelterId: id, organizationId: actor.organizationId, riskContext: risk(id, actor.organizationId), manualReviewRequired: false })), estimatedCount: (ids ?? []).length, incompleteCount: 0, partial: false,
    } })),
  };
  const service = new DashboardService(config, { loader, ai });
  const donor = base.get('Donation', 'DN-1')!;
  base.set('Donation', { ...donor, id: 'DN-OWN', donorId: 'USR-DONOR', donor: 'Fictional private donor', status: 'PENDING', quantity: 9999 });
  return { ...base, config, loader, factory, service, ai, history, movements, reads, assignments,
    app: createApp(config, base.logger, base.serviceAuth, base.service, undefined, undefined, undefined, undefined, service),
    unavailable: () => { ai.risk.mockRejectedValue(new AppError(503, 'AI_UNAVAILABLE', 'private-service secret')); ai.demand.mockRejectedValue(new AppError(503, 'AI_UNAVAILABLE', 'private-service secret')); },
  };
}
