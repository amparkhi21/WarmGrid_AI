import type { AuthContext } from '../auth/types';
import type { Environment } from '../config/env';
import { intelligenceSchema, type DashboardIntelligence } from '../integrations/dashboard-dto';
import type { AIRequestContext, AITransport } from '../integrations/ai/client';
import type { DemandEstimate, RiskAssessment } from '../integrations/ai/contracts';
import { AppError } from '../utils/app-error';
import { AIService } from './ai-service';
import { AISnapshotBuilder } from './ai-snapshot';
import { authorizedShelters, readonlyRepositories, type DashboardData } from './dashboard-data';

export type IntelligenceAI = Pick<AIService, 'risk' | 'demand'>;
export async function dashboardIntelligence(config: Environment, data: DashboardData, actor: AuthContext, shelterId: string | undefined, forecastHours: 0 | 24 | 48, context: AIRequestContext, dependency?: IntelligenceAI, transport?: AITransport): Promise<DashboardIntelligence> {
  if (!['NGO_ADMIN', 'SHELTER_MANAGER'].includes(actor.role)) throw new AppError(403, 'FORBIDDEN', 'Access denied');
  const ids = authorizedShelters(data, actor).filter(s => !shelterId || s.id === shelterId).map(s => s.id);
  const base: DashboardIntelligence = { availability: !config.AI_ENGINE_ENABLED ? 'DISABLED' : ids.length ? 'AVAILABLE' : 'NO_DATA', checkedAt: new Date().toISOString(), risks: [], priorityRanking: [],
    riskDistribution: { Critical: 0, High: 0, Moderate: 0, Low: 0, Unknown: ids.length }, demands: [], warnings: [], failures: [], suggestedNextActions: [], advisoryOnly: true, grantsExecutionPermission: false };
  if (!config.AI_ENGINE_ENABLED || !ids.length) return base;
  const deadline = AbortSignal.timeout(config.DASHBOARD_AI_TIMEOUT_MS), signal = context.signal ? AbortSignal.any([context.signal, deadline]) : deadline;
  const ctx = { requestId: context.requestId, signal };
  const ai = dependency ?? new AIService(config, { snapshots: new AISnapshotBuilder(config, () => readonlyRepositories(data)), ...(transport ? { client: transport } : {}) });
  const risks = new Map<string, RiskAssessment>();
  const storeRisk = (r: RiskAssessment) => { if (!ids.includes(r.shelterId) || r.organizationId !== actor.organizationId) throw new AppError(502, 'AI_INVALID_RESPONSE', 'Invalid AI scope'); risks.set(r.shelterId, r); };
  const tasks: { operation: string; execute: () => Promise<void> }[] = [{ operation: 'demand', execute: async () => {
    const raw = (await ai.demand(actor, ids, forecastHours, 'batch', ctx)).result;
    if (!('results' in raw)) throw new AppError(502, 'AI_INVALID_RESPONSE', 'Invalid AI shape');
    for (const d of raw.results as DemandEstimate[]) {
      if (!ids.includes(d.shelterId) || d.organizationId !== actor.organizationId) throw new AppError(502, 'AI_INVALID_RESPONSE', 'Invalid AI scope');
      if (!risks.has(d.shelterId)) storeRisk(d.riskContext);
    }
    base.demands = (raw.results as DemandEstimate[]).map(d => ({ shelterId: d.shelterId, forecastHours: d.forecastHours, calculatedAt: d.calculatedAt,
      assumptions: d.dataQuality.assumptions, manualReviewRequired: d.manualReviewRequired,
      resources: d.resources.map(r => ({ resourceType: r.resourceType, currentRequired: r.currentRequired, availableQuantity: r.availableQuantity, confirmedIncoming: r.confirmedIncoming, currentNetDemand: r.currentNetDemand, projectedNetDemand: r.projectedNetDemand })) }));
  } }];
  if (actor.role === 'NGO_ADMIN') tasks.push({ operation: 'ranking', execute: async () => {
    const raw = (await ai.risk(actor, ids, forecastHours === 48 ? 48 : 24, 'ranking', ctx)).result;
    if (!('ranked' in raw)) throw new AppError(502, 'AI_INVALID_RESPONSE', 'Invalid AI shape');
    [...raw.ranked.map(r => r.assessment), ...raw.manualReview, ...raw.excluded.map(r => r.assessment)].forEach(storeRisk);
    base.priorityRanking = raw.ranked.map(r => ({ position: r.position, shelterId: r.assessment.shelterId, explanation: r.rankingExplanation }));
  } });
  const results = await Promise.allSettled(tasks.map(t => t.execute()));
  results.forEach((result, i) => { if (result.status === 'rejected') base.failures.push({ operation: tasks[i]!.operation, code: deadline.aborted ? 'AI_TIMEOUT' : result.reason instanceof AppError ? result.reason.code : 'AI_UNAVAILABLE' }); });
  base.risks = [...risks.values()].sort((a, b) => a.shelterId.localeCompare(b.shelterId)).map(r => ({ shelterId: r.shelterId, riskScore: r.riskScore, riskLevel: r.riskLevel, provisional: r.provisional,
    manualReviewRequired: r.manualReviewRequired, calculatedAt: r.calculatedAt, dataQuality: r.dataQuality.state,
    dataQualityIssues: r.dataQuality.issues,
    weather: r.weather ? { source: r.weather.source ?? 'UNKNOWN', observedAt: r.weather.observedAt, expiresAt: r.weather.expiresAt, isStale: r.weather.isStale ?? true, isCached: r.weather.isCached ?? false,
      currentTemperature: r.weather.currentTemperature, forecastHours: r.weather.forecastHours ?? null, coverageComplete: r.weather.coverage?.complete ?? null } : null }));
  base.riskDistribution = Object.fromEntries(['Critical', 'High', 'Moderate', 'Low'].map(level => [level, base.risks.filter(r => r.riskLevel === level && r.riskScore !== null).length]));
  base.riskDistribution.Unknown = ids.length - Object.values(base.riskDistribution).reduce((a, b) => a + b, 0);
  base.availability = base.failures.length === tasks.length ? 'UNAVAILABLE' : base.failures.length || base.risks.length !== ids.length || base.demands.length !== ids.length ? 'PARTIAL' : 'AVAILABLE';
  if (base.risks.some(r => r.provisional || r.weather?.isStale || r.manualReviewRequired) || base.demands.some(d => d.manualReviewRequired)) { base.warnings.push('Some AI assessments are provisional, stale or require manual review.'); if (base.availability === 'AVAILABLE') base.availability = 'PARTIAL'; }
  if (base.failures.length) base.warnings.push('Some AI operations are unavailable; no missing risk is classified as low.');
  base.suggestedNextActions = [{ action: 'Review current shelter shortages', href: '/api/v1/analytics/shelters' }, { action: 'Explicitly request advisory allocation recommendations if authorized', href: '/api/v1/ai/allocation/recommend' }];
  if (actor.role === 'SHELTER_MANAGER') base.suggestedNextActions = [{ action: 'Review assigned shelter requirements', href: '/api/v1/shelters' }];
  return intelligenceSchema.parse(base);
}
