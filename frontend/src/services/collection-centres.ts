import type { ApiClient } from '../api/client';
import type * as C from '../types/contracts';
import type { PageParams } from '../types/api';
import { entityId, reader, type Params, type ReadOptions } from './shared';
export function createCollectionCentreService(client: ApiClient) {
  const get = reader(client), path = (id: string) => '/collection-centres/' + entityId(id);
  return {
    list: (params: Params<Omit<C.ListManagementParams, 'risk'>> = {}, options?: ReadOptions) => get<C.CollectionCentrePage>('/collection-centres', params, options),
    eligible: (params: PageParams = {}, options?: ReadOptions) => get<C.EligibleCentrePage>('/collection-centres/eligible', params, options),
    get: (id: string, options?: ReadOptions) => client.get<C.CollectionCentre>(path(id), options),
    inventory: (id: string, options?: ReadOptions) => client.get<C.CentreInventory>(path(id) + '/inventory', options),
    create: (body: C.CreateCentreBody, options?: ReadOptions) => client.post<C.CollectionCentre>('/collection-centres', body, options),
    update: (id: string, body: C.PatchCentreBody, options?: ReadOptions) => client.patch<C.CollectionCentre>(path(id), body, options),
  };
}
