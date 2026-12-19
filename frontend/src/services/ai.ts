import type { ApiClient } from '../api/client';
import type * as C from '../types/contracts';
import type { Analysis, WeatherAnalysis } from '../types/ai';
import { entityId, reader, type Params, type ReadOptions, type MutationOptions } from './shared';
const aiOptions=(options?:ReadOptions)=>({timeoutMs:60000,...options});
/** Only Express routes are exposed. Calculations never execute delivery/approval actions. */
export function createAIService(client: ApiClient) {
  const get = reader(client);
  return {
    health: (options?: ReadOptions) => client.get<C.AIHealth>('/ai/health', aiOptions(options)),
    capabilities: (options?: ReadOptions) => client.get<C.BackendAICapabilities>('/ai/capabilities', aiOptions(options)),
    weather: (id: string, params: Params<C.WeatherQueryParams> = {}, options?: ReadOptions) => get<WeatherAnalysis<C.WeatherData>>('/ai/weather/shelters/' + entityId(id), params, aiOptions(options)),
    weatherBatch: (body: C.BatchAnalysisBody, options?: ReadOptions) => client.post<WeatherAnalysis<C.WeatherBatchData>>('/ai/weather/batch', body, aiOptions(options)),
    risk: (id: string, params: Params<C.AnalysisQueryParams> = {}, options?: ReadOptions) => get<Analysis<C.RiskAssessment>>('/ai/risk/shelters/' + entityId(id), params, aiOptions(options)),
    riskBatch: (body: C.BatchAnalysisBody, options?: ReadOptions) => client.post<Analysis<C.RiskBatchData>>('/ai/risk/batch', body, aiOptions(options)),
    riskRanking: (params: Params<C.AnalysisQueryParams> = {}, options?: ReadOptions) => get<Analysis<C.RiskRankingData>>('/ai/risk/ranking', params, aiOptions(options)),
    demand: (id: string, params: Params<C.AnalysisQueryParams> = {}, options?: ReadOptions) => get<Analysis<C.DemandEstimate>>('/ai/demand/shelters/' + entityId(id), params, aiOptions(options)),
    demandBatch: (body: C.BatchAnalysisBody, options?: ReadOptions) => client.post<Analysis<C.DemandBatchData>>('/ai/demand/batch', body, aiOptions(options)),
    demandSummary: (params: Params<C.AnalysisQueryParams> = {}, options?: ReadOptions) => get<Analysis<C.DemandSummaryData>>('/ai/demand/summary', params, aiOptions(options)),
    recommendAllocation: (body: C.AllocationOptionsBody = {}, options?: ReadOptions) => client.post<C.AIRecommendation>('/ai/allocation/recommend', body, aiOptions(options)),
    compareAllocation: (body: C.AllocationCompareBody, options?: ReadOptions) => client.post<C.AllocationComparison>('/ai/allocation/compare', body, aiOptions(options)),
    runSimulation: (body: C.SimulationRunBody, options?: ReadOptions) => client.post<Analysis<C.SimulationRunData>>('/ai/simulations/run', body, aiOptions(options)),
    compareSimulations: (body: C.SimulationCompareBody, options?: ReadOptions) => client.post<Analysis<C.SimulationCompareData>>('/ai/simulations/compare', body, aiOptions(options)),
    recommendReallocation: (body: C.ReallocationOptionsBody, options?: ReadOptions) => client.post<Analysis<C.ReallocationRecommendation>>('/ai/reallocation/recommend', body, aiOptions(options)),
    compareReallocation: (body: C.ReallocationCompareBody, options?: ReadOptions) => client.post<Analysis<C.ReallocationBatchData>>('/ai/reallocation/compare', body, aiOptions(options)),
    explainRisk: (body: C.ExplainShelterBody, options?: ReadOptions) => client.post<C.ExplanationResponse>('/ai/explain/risk', body, aiOptions(options)),
    explainDemand: (body: C.ExplainShelterBody, options?: ReadOptions) => client.post<C.ExplanationResponse>('/ai/explain/demand', body, aiOptions(options)),
    explainAllocation: (body: C.ExplainAllocationBody, options?: ReadOptions) => client.post<C.ExplanationResponse>('/ai/explain/allocation', body, aiOptions(options)),
    explainReallocation: (body: C.ExplainReallocationBody, options?: ReadOptions) => client.post<C.ExplanationResponse>('/ai/explain/reallocation', body, aiOptions(options)),
    chat: (body: C.AssistantInputBody, options?: ReadOptions) => client.post<C.AssistantResponse>('/ai/assistant/chat', body, aiOptions(options)),
    createProposal: (body: C.ProposalInputBody, options: MutationOptions) => client.post<C.Allocation>('/ai/allocation/create-proposal', body, aiOptions(options)),
  };
}
