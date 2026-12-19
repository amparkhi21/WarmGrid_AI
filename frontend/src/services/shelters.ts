import type { ApiClient } from '../api/client';
import type * as C from '../types/contracts';
import { entityId, reader, type Params, type ReadOptions } from './shared';
export function createShelterService(client: ApiClient) {
  const get = reader(client), path = (id: string) => '/shelters/' + entityId(id);
  return {
    list: (params: Params<C.ListManagementParams> = {}, options?: ReadOptions) => get<C.ShelterPage>('/shelters', params, options),
    get: (id: string, options?: ReadOptions) => client.get<C.Shelter>(path(id), options),
    shortages: (id: string, options?: ReadOptions) => client.get<C.ShelterShortages>(path(id) + '/shortages', options),
    create: (body: C.CreateShelterBody, options?: ReadOptions) => client.post<C.Shelter>('/shelters', body, options),
    update: (id: string, body: C.PatchShelterBody, options?: ReadOptions) => client.patch<C.Shelter>(path(id), body, options),
    updateRequirements: (id: string, body: C.PatchRequirementsBody, options?: ReadOptions) => client.patch<C.Shelter>(path(id) + '/requirements', body, options),
  };
}
