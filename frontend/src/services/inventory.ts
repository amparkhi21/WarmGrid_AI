import type { ApiClient } from '../api/client';
import type * as C from '../types/contracts';
import { reader, type Params, type ReadOptions } from './shared';
export function createInventoryService(client: ApiClient) {
  const get = reader(client);
  return {
    list: (params: Params<C.InventoryQueryParams> = {}, options?: ReadOptions) => get<C.InventoryPage>('/inventory', params, options),
    summary: (params: Params<Omit<C.InventoryQueryParams, 'cursor'>> = {}, options?: ReadOptions) => get<C.InventorySummary>('/inventory/summary', params, options),
    lowStock: (params: Params<C.InventoryQueryParams> = {}, options?: ReadOptions) => get<C.InventoryPage>('/inventory/low-stock', params, options),
    transactions: (params: Params<C.MovementQueryParams> = {}, options?: ReadOptions) => get<C.InventoryMovementPage>('/inventory/transactions', params, options),
  };
}
