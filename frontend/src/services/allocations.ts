import type { ApiClient } from '../api/client';
import type * as C from '../types/contracts';
import { entityId, reader, type Params, type ReadOptions, type MutationOptions } from './shared';
export function createAllocationService(client: ApiClient) {
  const get = reader(client), path = (id: string) => '/allocations/' + entityId(id);
  return {
    list: (params: Params<C.AllocationQueryParams> = {}, options?: ReadOptions) => get<C.AllocationPage>('/allocations', params, options),
    reviewRequired: (params: Params<C.AllocationQueryParams> = {}, options?: ReadOptions) => get<C.AllocationPage>('/allocations/review-required', params, options),
    get: (id: string, options?: ReadOptions) => client.get<C.Allocation>(path(id), options),
    validate: (id: string, options?: ReadOptions) => client.get<C.AllocationValidation>(path(id) + '/validate', options),
    propose: (body: C.CreateAllocationBody, options: MutationOptions) => client.post<C.Allocation>('/allocations', body, options),
    approve: (id: string, body: C.ApproveAllocationBody, options: MutationOptions) => client.post<C.Allocation>(path(id) + '/approve', body, options),
    reject: (id: string, body: C.DecideAllocationBody, options: MutationOptions) => client.post<C.Allocation>(path(id) + '/reject', body, options),
    cancel: (id: string, body: C.DecideAllocationBody, options: MutationOptions) => client.post<C.Allocation>(path(id) + '/cancel', body, options),
  };
}
