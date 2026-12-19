import type { ApiClient } from '../api/client';
import type * as C from '../types/contracts';
import { entityId, reader, type Params, type ReadOptions, type MutationOptions } from './shared';
export function createVolunteerService(client: ApiClient) {
  const get = reader(client);
  return {
    list: (params: Params<C.VolunteerQueryParams> = {}, options?: ReadOptions) => get<C.VolunteerPage>('/volunteers', params, options),
    me: (options?: ReadOptions) => client.get<C.Volunteer>('/volunteers/me', options),
    get: (id: string, options?: ReadOptions) => client.get<C.Volunteer>('/volunteers/' + entityId(id), options),
    deliveries: (params: Params<C.DeliveryQueryParams> = {}, options?: ReadOptions) => get<C.DeliveryPage>('/volunteers/me/deliveries', params, options),
    history: (params: Params<C.VolunteerQueryParams> = {}, options?: ReadOptions) => get<C.DeliveryHistoryPage>('/volunteers/me/history', params, options),
    setAvailability: (body: C.AvailabilityBody, options: MutationOptions) => client.patch<C.Volunteer>('/volunteers/me/availability', body, options),
  };
}
