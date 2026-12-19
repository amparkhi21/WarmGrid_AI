import type { ApiClient } from '../api/client';
import type * as C from '../types/contracts';
import { reader, type Params, type ReadOptions } from './shared';
export type AnalyticsSection = 'overview' | 'inventory' | 'donations' | 'deliveries' | 'shelters' | 'impact' | 'trends';
export function createAnalyticsService(client: ApiClient) {
  const get = reader(client);
  return { get: (section: AnalyticsSection, params: Params<C.AnalyticsQueryParams> = {}, options?: ReadOptions) => {
    if (!['overview', 'inventory', 'donations', 'deliveries', 'shelters', 'impact', 'trends'].includes(section)) throw new Error('Unsupported analytics section');
    return get<C.AnalyticsResponse>('/analytics/' + section, params, options);
  } };
}
