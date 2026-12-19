import type { ApiClient } from '../api/client';
import type * as C from '../types/contracts';
import { reader, type Params, type ReadOptions } from './shared';
export function createAlertService(client: ApiClient) {
  const get = reader(client);
  return {
    list: (params: Params<C.AlertsQueryParams> = {}, options?: ReadOptions) => get<C.AlertsResponse>('/alerts', params, options),
    summary: (params: Params<C.AlertsQueryParams> = {}, options?: ReadOptions) => get<C.AlertsSummaryResponse>('/alerts/summary', params, options),
  };
}
