import type { ApiClient } from '../api/client';
import type * as C from '../types/contracts';
import { reader, type Params, type ReadOptions } from './shared';
export function createDashboardService(client: ApiClient) {
  const get = reader(client);
  return {
    get: (params: Params<C.DashboardQueryParams> = {}, options?: ReadOptions) => get<C.DashboardResponse>('/dashboard', params, options),
    activity: (params: Params<C.DashboardQueryParams> = {}, options?: ReadOptions) => get<C.ActivityResponse>('/dashboard/activity', params, options),
    intelligence: (params: Params<C.AiDashboardQueryParams> = {}, options?: ReadOptions) => get<C.AiDashboardResponse>('/dashboard/ai', params, options),
  };
}
