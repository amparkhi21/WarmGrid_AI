import type { ApiClient } from '../api/client';
import type * as C from '../types/contracts';
import { entityId, reader, type Params, type ReadOptions, type MutationOptions } from './shared';
export function createDonationService(client: ApiClient) {
  const get = reader(client), path = (id: string) => '/donations/' + entityId(id);
  return {
    list: (params: Params<C.DonationQueryParams> = {}, options?: ReadOptions) => get<C.DonationPage>('/donations', params, options),
    get: (id: string, options?: ReadOptions) => client.get<C.Donation>(path(id), options),
    create: (body: C.CreateDonationBody, options: MutationOptions) => client.post<C.Donation>('/donations', body, options),
    receive: (id: string, options: MutationOptions) => client.post<C.Donation>(path(id) + '/receive', {}, options),
    cancel: (id: string, options?: ReadOptions) => client.post<C.Donation>(path(id) + '/cancel', {}, options),
  };
}
