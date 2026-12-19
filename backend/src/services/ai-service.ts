import type { z } from 'zod';
import type { AuthContext } from '../auth/types';
import type { Environment } from '../config/env';
import { AIEngineClient, type AIRequestContext, type AITransport } from '../integrations/ai/client';
import type { AIExplanation, AllocationResult, ExplanationContext, ScenarioDefinition } from '../integrations/ai/contracts';
import { RecommendationSigner } from '../integrations/ai/recommendation';
import { AppError } from '../utils/app-error';
import type * as v from '../validators/ai';
import { AllocationService } from './allocation-service';
import { AISnapshotBuilder, allocationInput, reallocationInput, workFingerprint, type TrustedSnapshot } from './ai-snapshot';
import { requestFingerprint } from './donation-service';
import { safeQuantitySum } from './management-calculations';

export class AIService {
  private readonly client: AITransport;
  private readonly snapshots: AISnapshotBuilder;
  private readonly allocations: AllocationService;
  private readonly signer: RecommendationSigner;
  private readonly cache = new Map<string, { expires: number; value: unknown; bytes: number }>();
  private cacheBytes = 0;
  constructor(private readonly config: Environment, dependencies: { client?: AITransport; snapshots?: AISnapshotBuilder; allocations?: AllocationService } = {}) {
    this.client = dependencies.client ?? new AIEngineClient(config); this.snapshots = dependencies.snapshots ?? new AISnapshotBuilder(config);
    this.allocations = dependencies.allocations ?? new AllocationService(config); this.signer = new RecommendationSigner(config);
  }
  private authorize(actor: AuthContext, admin = false) {
    if (actor.role !== 'NGO_ADMIN' && (admin || actor.role !== 'SHELTER_MANAGER')) throw new AppError(403, 'FORBIDDEN', 'Access denied');
    if (!this.config.AI_ENGINE_ENABLED) throw new AppError(503, 'AI_DISABLED', 'AI integration is disabled');
  }
  private result<T>(snapshot: TrustedSnapshot, result: T) {
    this.scopeCheck(snapshot, result);
    return { result, snapshot: snapshot.metadata };
  }
  private scopeCheck(snapshot: TrustedSnapshot, data: unknown) {
    const shelters = new Set(snapshot.records.shelters.map(s => s.id));
    const org = snapshot.records.shelters[0]!.organizationId;
    const inspect = (value: unknown): void => {
      if (Array.isArray(value)) { value.forEach(inspect); return; }
      if (!value || typeof value !== 'object') return;
      for (const [key, entry] of Object.entries(value)) {
        if ((key === 'organizationId' && entry !== org) || (['shelterId', 'recommendedShelterId', 'currentShelterId', 'beforeShelterId', 'afterShelterId'].includes(key) && typeof entry === 'string' && !shelters.has(entry))) throw new AppError(502, 'AI_INVALID_RESPONSE', 'AI service returned an invalid response');
        inspect(entry);
      }
    };
    inspect(data);
  }
  async health(actor: AuthContext, context: AIRequestContext) {
    if (!['NGO_ADMIN', 'SHELTER_MANAGER'].includes(actor.role)) throw new AppError(403, 'FORBIDDEN', 'Access denied');
    if (!this.config.AI_ENGINE_ENABLED) return { enabled: false, available: false, status: 'DISABLED' };
    try { const health = await this.client.call('health', {}, context); return { enabled: true, available: true, status: health.status, version: health.version }; }
    catch (e) { if (!(e instanceof AppError)) throw e; return { enabled: true, available: false, status: 'UNAVAILABLE', code: e.code }; }
  }
  async capabilities(actor: AuthContext, context: AIRequestContext) {
    this.authorize(actor); const c = await this.client.call('capabilities', {}, context);
    return { implementedFeatures: c.implementedFeatures, languages: c.languages, bedrockEnabled: c.bedrockEnabled,
      fallbackAvailable: c.fallbackAvailable, paidInferenceAllowed: false, advisoryOnly: true,
      allocationPolicy: 'FAIR_SHARE_THEN_GREEDY_PRIORITY', simulationTypes: ['TEMPERATURE_CHANGE', 'ADDITIONAL_DONATION', 'INVENTORY_REDUCTION', 'OCCUPANCY_CHANGE', 'REQUIREMENT_CHANGE', 'COLLECTION_CENTRE_UNAVAILABLE', 'DELIVERY_DELAY', 'COMBINED_SCENARIO'] };
  }
  async weather(actor: AuthContext, ids: string[], hours: 24 | 48, current: boolean, batch: boolean, context: AIRequestContext) {
    this.authorize(actor); const snapshot = await this.snapshots.build(actor, ids);
    const key = requestFingerprint([snapshot.metadata.fingerprint, ids, hours, current, batch, this.config.AI_ENGINE_URL]);
    const now = Date.now();
    for (const [k, entry] of this.cache) if (entry.expires <= now) { this.cacheBytes -= entry.bytes; this.cache.delete(k); }
    const cached = this.cache.get(key);
    if (cached) return { ...this.result(snapshot, structuredClone(cached.value)), backendCacheHit: true };
    const s = snapshot.shelters[0]!;
    const result = batch ? await this.client.call('weatherBatch', { hours, locations: snapshot.shelters.map(s => ({ shelterId: s.id, latitude: s.lat, longitude: s.lng })) }, context)
      : current ? await this.client.call('weatherCurrent', { latitude: s.lat, longitude: s.lng }, context)
      : await this.client.call('weatherForecast', { latitude: s.lat, longitude: s.lng, hours }, context);
    const items = 'results' in result ? result.results.flatMap(r => r.data ? [r.data] : []) : [result];
    const expires = Math.min(now + this.config.AI_ENGINE_CACHE_TTL_SECONDS * 1000, ...items.map(w => Date.parse(w.expiresAt)));
    if (items.length && !('failedCount' in result && result.failedCount > 0) && !items.some(w => w.isStale) && expires > now) {
      const bytes = Buffer.byteLength(JSON.stringify(result));
      if (bytes <= 8388608) { while (this.cache.size >= 100 || this.cacheBytes + bytes > 8388608) { const k = this.cache.keys().next().value!; this.cacheBytes -= this.cache.get(k)!.bytes; this.cache.delete(k); }
        this.cache.set(key, { value: structuredClone(result), expires, bytes }); this.cacheBytes += bytes; }
    }
    return { ...this.result(snapshot, result), backendCacheHit: false };
  }
  async risk(actor: AuthContext, ids: string[] | undefined, hours: 24 | 48, mode: 'single' | 'batch' | 'ranking', context: AIRequestContext) {
    this.authorize(actor, mode === 'ranking'); const snapshot = await this.snapshots.build(actor, ids);
    const input = { organizationId: actor.organizationId, confirmedIncoming: snapshot.incoming.map(({ deliveryStatus: _status, alreadyIncludedInAvailable: _included, expectedArrivalAt: _arrival, ...r }) => r), hours };
    const result = mode === 'single' ? await this.client.call('risk', { ...input, shelter: snapshot.shelters[0]! }, context)
      : mode === 'batch' ? await this.client.call('riskBatch', { ...input, shelters: snapshot.shelters }, context)
      : await this.client.call('riskRanking', { ...input, shelters: snapshot.shelters }, context);
    return this.result(snapshot, result);
  }
  async demand(actor: AuthContext, ids: string[] | undefined, forecastHours: 0 | 24 | 48, mode: 'single' | 'batch' | 'summary', context: AIRequestContext) {
    this.authorize(actor, mode === 'summary'); const snapshot = await this.snapshots.build(actor, ids);
    const input = { organizationId: actor.organizationId, confirmedIncoming: snapshot.incoming, forecastHours, asOf: snapshot.metadata.generatedAt };
    const result = mode === 'single' ? await this.client.call('demand', { ...input, shelter: snapshot.shelters[0]! }, context)
      : mode === 'batch' ? await this.client.call('demandBatch', { ...input, shelters: snapshot.shelters }, context)
      : await this.client.call('demandSummary', { ...input, shelters: snapshot.shelters }, context);
    return this.result(snapshot, result);
  }
  private async allocate(actor: AuthContext, options: v.AllocationOptions, snapshot: TrustedSnapshot, context: AIRequestContext) {
    const result = await this.client.call('allocation', allocationInput(snapshot, actor.organizationId, { resourceTypes: options.resourceTypes, demandMode: options.demandMode, forecastHours: options.forecastHours }), context);
    this.scopeCheck(snapshot, result);
    return result;
  }
  private references(actor: AuthContext, snapshot: TrustedSnapshot, result: AllocationResult) {
    return result.recommendations.map(line => {
      const s = snapshot.records.shelters.find(s => s.id === line.shelterId), c = snapshot.records.centres.find(c => c.id === line.collectionCentreId), stock = snapshot.records.inventory.find(i => i.id === line.inventoryId);
      if (!s || !c || !stock || stock.collectionCentreId !== c.id || stock.resourceType !== line.resourceType || line.quantity > stock.availableQuantity
        || line.inventoryVersion !== stock.version || line.requirementVersion !== (s.requirementVersion ?? s.version)) throw new AppError(502, 'AI_INVALID_RESPONSE', 'AI service returned an invalid response');
      const canConvert = !result.planningOnly && !line.planningOnly && line.quantity <= 1000000 && line.backendProposalPartCount === 1;
      return { ...line, ...(canConvert ? this.signer.issue(actor, { shelterId: line.shelterId, collectionCentreId: line.collectionCentreId,
        resourceType: line.resourceType, quantity: line.quantity, priorityScore: line.priorityScore, explanation: line.explanation.slice(0, 2000),
        shelterVersion: s.version, centreVersion: c.version, inventoryVersion: stock.version, requirementVersion: s.requirementVersion ?? s.version,
        workFingerprint: workFingerprint(snapshot.records.allocations, snapshot.records.deliveries, s.id) }) : {}), canCreateProposal: canConvert };
    });
  }
  async allocation(actor: AuthContext, options: v.AllocationOptions, context: AIRequestContext) {
    this.authorize(actor, true); const snapshot = await this.snapshots.build(actor, undefined, true), result = await this.allocate(actor, options, snapshot, context);
    return this.result(snapshot, { ...result, recommendations: this.references(actor, snapshot, result) });
  }
  async compareAllocation(actor: AuthContext, options: v.AllocationOptions[], context: AIRequestContext) {
    this.authorize(actor, true); const snapshot = await this.snapshots.build(actor, undefined, true);
    const results = []; for (const option of options) results.push({ options: option, result: await this.allocate(actor, option, snapshot, context) });
    return this.result(snapshot, { comparisons: results, policy: 'FAIR_SHARE_THEN_GREEDY_PRIORITY', warning: 'The engine exposes one fixed allocation policy; comparisons vary resource selection or demand basis.' });
  }
  private validateScenarios(snapshot: TrustedSnapshot, scenarios: ScenarioDefinition[]) {
    for (const scenario of scenarios) {
      if (scenario.id === 'BASELINE' || (scenario.type === 'COMBINED_SCENARIO' ? scenario.modifications.length < 2 : scenario.modifications.length !== 1 || scenario.modifications[0]!.type !== scenario.type)) throw new AppError(400, 'AI_INVALID_SCENARIO', 'Invalid scenario definition');
      for (const m of scenario.modifications) {
        if (('shelterId' in m && !snapshot.shelters.some(s => s.id === m.shelterId)) || ('shelterIds' in m && m.shelterIds?.some(id => !snapshot.shelters.some(s => s.id === id)))
          || ('centreId' in m && !snapshot.records.centres.some(c => c.id === m.centreId)) || ('allocationId' in m && !snapshot.incoming.some(a => a.allocationId === m.allocationId))) throw unavailable();
        if (m.type === 'OCCUPANCY_CHANGE' && [m.newOccupancy, m.occupancyDelta, m.occupancyChangePercent].filter(v => v !== undefined && v !== null).length !== 1) throw new AppError(400, 'AI_INVALID_SCENARIO', 'Specify exactly one occupancy change');
        if (m.type === 'DELIVERY_DELAY' && !snapshot.incoming.find(a => a.allocationId === m.allocationId)?.expectedArrivalAt) throw new AppError(422, 'AI_MISSING_ARRIVAL_TIME', 'Delivery delay simulation requires a recorded expected arrival time');
      }
    }
  }
  async simulate(actor: AuthContext, input: z.infer<typeof v.simulationRun> | z.infer<typeof v.simulationCompare>, context: AIRequestContext) {
    this.authorize(actor, true); const snapshot = await this.snapshots.build(actor, undefined, true);
    this.validateScenarios(snapshot, 'scenario' in input ? [input.scenario] : input.scenarios);
    const baseline = { ...allocationInput(snapshot, actor.organizationId, { resourceTypes: input.resourceTypes, forecastHours: input.forecastHours, demandMode: 'PROJECTED' }), demandMode: 'PROJECTED' as const, weatherMode: 'FETCH_ONCE' as const };
    if ('scenarios' in input && ((input.objective === undefined) !== (input.objectiveResource === undefined) || input.objectiveResource && !input.resourceTypes.includes(input.objectiveResource))) throw new AppError(400, 'AI_INVALID_SCENARIO', 'Invalid comparison objective');
    const result = 'scenario' in input ? await this.client.call('simulation', { baseline, scenario: input.scenario }, context)
      : await this.client.call('simulationCompare', { baseline, scenarios: input.scenarios, objective: input.objective, objectiveResource: input.objectiveResource }, context);
    return this.result(snapshot, result);
  }
  async reallocate(actor: AuthContext, ids: string[], forecastHours: 24 | 48, batch: boolean, context: AIRequestContext) {
    this.authorize(actor, true); const snapshot = await this.snapshots.build(actor, undefined, true);
    if (ids.some(id => !snapshot.records.deliveries.some(d => d.id === id))) throw unavailable();
    const payload = reallocationInput(snapshot, actor.organizationId, forecastHours);
    const result = batch ? await this.client.call('reallocationBatch', { snapshot: payload, deliveryIds: ids }, context)
      : await this.client.call('reallocation', { snapshot: payload, deliveryId: ids[0]! }, context);
    for (const line of 'recommendations' in result ? result.recommendations : [result]) {
      const d = snapshot.records.deliveries.find(d => d.id === line.deliveryId);
      if (!d || (line.quantity !== null && line.quantity !== d.quantity) || line.grantsExecutionPermission) throw new AppError(502, 'AI_INVALID_RESPONSE', 'AI service returned an invalid response');
    }
    return this.result(snapshot, result);
  }
  private async generationAllowed(context: AIRequestContext) {
    const capabilities = await this.client.call('capabilities', {}, context);
    if (capabilities.bedrockEnabled) throw new AppError(503, 'AI_PAID_INFERENCE_DISABLED', 'Paid inference is disabled for this integration');
  }
  async explain(actor: AuthContext, feature: 'risk' | 'demand' | 'allocation' | 'reallocation', input: z.infer<typeof v.explainShelter> | z.infer<typeof v.explainAllocation> | z.infer<typeof v.explainReallocation>, context: AIRequestContext) {
    this.authorize(actor, feature === 'allocation' || feature === 'reallocation'); await this.generationAllowed(context);
    const calculation: ExplanationContext = { organizationId: actor.organizationId, synthetic: actor.profile.isDemo };
    if (feature === 'risk' && 'shelterId' in input) calculation.risks = [(await this.risk(actor, [input.shelterId], 24, 'single', context)).result as import('../integrations/ai/contracts').RiskAssessment];
    if (feature === 'demand' && 'shelterId' in input) calculation.demands = [(await this.demand(actor, [input.shelterId], input.forecastHours, 'single', context)).result as import('../integrations/ai/contracts').DemandEstimate];
    if (feature === 'allocation' && 'resourceTypes' in input) { const snapshot = await this.snapshots.build(actor, undefined, true); calculation.allocation = await this.allocate(actor, input, snapshot, context); }
    if (feature === 'reallocation' && 'deliveryId' in input) calculation.reallocation = (await this.reallocate(actor, [input.deliveryId], input.forecastHours, false, context)).result;
    const operation = { risk: 'explainRisk', demand: 'explainDemand', allocation: 'explainAllocation', reallocation: 'explainReallocation' } as const;
    return this.checkFacts(calculation, await this.client.call(operation[feature], { context: calculation, language: input.language }, context));
  }
  private checkGeneration(result: AIExplanation) {
    if (result.generationMode !== 'DETERMINISTIC_FALLBACK' || result.provider !== 'DETERMINISTIC' || result.providerExecution !== 'NOT_CALLED') throw new AppError(502, 'AI_INVALID_RESPONSE', 'AI generation mode does not match configured policy');
    return { ...result, suggestedCalculationEndpoint: result.suggestedCalculationEndpoint === '/api/v1/simulation/run' ? '/api/v1/ai/simulations/run' : null };
  }
  private checkFacts(context: ExplanationContext, result: AIExplanation) {
    const subjects = new Set<string>();
    const visit = (v: unknown): void => {
      if (Array.isArray(v)) { v.forEach(visit); return; }
      if (!v || typeof v !== 'object') return;
      for (const [k, value] of Object.entries(v)) { if (['shelterId', 'deliveryId', 'currentShelterId', 'recommendedShelterId'].includes(k) && typeof value === 'string') subjects.add(value); visit(value); }
    };
    visit(context);
    if (context.allocation) subjects.add('RESOURCE_SUMMARY');
    if (result.facts.some(f => !subjects.has(f.subjectId))) throw new AppError(502, 'AI_INVALID_RESPONSE', 'AI service returned evidence outside the authorized context');
    return this.checkGeneration(result);
  }
  async assistant(actor: AuthContext, input: z.infer<typeof v.assistantInput>, context: AIRequestContext) {
    this.authorize(actor); await this.generationAllowed(context);
    const snapshot = await this.snapshots.build(actor, input.shelterIds, actor.role === 'NGO_ADMIN');
    const demands = await this.client.call('demandBatch', { organizationId: actor.organizationId, shelters: snapshot.shelters, confirmedIncoming: snapshot.incoming, forecastHours: 0, asOf: snapshot.metadata.generatedAt }, context);
    this.scopeCheck(snapshot, demands);
    const calculation: ExplanationContext = { organizationId: actor.organizationId, synthetic: actor.profile.isDemo, demands: demands.results, risks: demands.results.map(d => d.riskContext) };
    if (actor.role === 'NGO_ADMIN' && /stock|availab|centre|center|allocat|kitne|paas|उपलब्ध|कितने/i.test(input.question)) calculation.allocation = await this.allocate(actor, { resourceTypes: ['BLANKET'], demandMode: 'CURRENT', forecastHours: 24 }, snapshot, context);
    const idsInQuestion = input.question.match(/\b(?:SH|DL|CC|AL)-[A-Za-z0-9_-]+\b/gi) ?? [];
    const question = /centre|center|केंद्र/i.test(input.question) ? `allocation recommendations ${idsInQuestion.join(' ')}` : input.question;
    const result = this.checkFacts(calculation, await this.client.call('assistant', { context: calculation, question, history: input.history, language: input.language }, context));
    const quantities = Object.fromEntries(['BLANKET', 'JACKET', 'SWEATER', 'GLOVES', 'SOCKS', 'OTHER'].map(type => [type, safeQuantitySum(snapshot.records.inventory.filter(i => i.resourceType === type && i.status === 'ACTIVE' && snapshot.records.centres.some(c => c.id === i.collectionCentreId && c.status === 'ACTIVE')).map(i => i.availableQuantity))]));
    const stockQuestion = actor.role === 'NGO_ADMIN' && /availab|\bstock\b|\bpaas\b|उपलब्ध|स्टॉक/i.test(input.question) && /blanket|kambal|कंबल/i.test(input.question) && idsInQuestion.length === 0;
    const answer = stockQuestion ? input.language === 'hi' ? `सक्रिय संग्रह केंद्रों में ${quantities.BLANKET} कंबल उपलब्ध हैं। आरक्षित और परिवहन में मौजूद कंबल इसमें शामिल नहीं हैं।`
      : input.language === 'hinglish' ? `Active collection centres mein ${quantities.BLANKET} blankets available hain. Reserved aur in-transit stock ismein shamil nahi hai.`
      : `${quantities.BLANKET} blankets are available at active collection centres. Reserved and in-transit stock are excluded.` : result.summary;
    return this.result(snapshot, { ...result, answer, answerGenerationMode: stockQuestion ? 'BACKEND_DATABASE_FACT_TEMPLATE' : 'AI_ENGINE_DETERMINISTIC_FALLBACK',
      ...(actor.role === 'NGO_ADMIN' ? { inventoryGrounding: { basis: 'DATABASE_AVAILABLE_STOCK', quantities } } : {}) });
  }
  async createProposal(actor: AuthContext, reference: string, key: string, context: AIRequestContext) {
    this.authorize(actor, true); const proof = this.signer.verify(actor, reference, key);
    return this.allocations.propose(actor, { shelterId: proof.shelterId, collectionCentreId: proof.collectionCentreId, resourceType: proof.resourceType,
      quantity: proof.quantity, priorityScore: proof.priorityScore, explanation: proof.explanation }, key, context.requestId, 'AI', proof);
  }
}
function unavailable() { return new AppError(404, 'RESOURCE_UNAVAILABLE', 'Resource unavailable'); }
