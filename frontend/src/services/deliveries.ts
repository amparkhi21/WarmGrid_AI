import type { ApiClient } from '../api/client';
import type * as C from '../types/contracts';
import { entityId, reader, type Params, type ReadOptions, type MutationOptions } from './shared';
type Bodies = { claim: C.DeliveryActionBody; unclaim: C.DeliveryActionBody; pickup: C.DeliveryConfirmationBody; 'start-transit': C.DeliveryActionBody; complete: C.DeliveryConfirmationBody; fail: C.DeliveryFailureBody; return: C.DeliveryConfirmationBody; reassign: C.DeliveryReassignmentBody };
export function createDeliveryService(client: ApiClient) {
  const get = reader(client), path = (id: string) => '/deliveries/' + entityId(id);
  return {
    list: (params: Params<C.DeliveryQueryParams> = {}, options?: ReadOptions) => get<C.DeliveryPage>('/deliveries', params, options),
    available: (params: Params<C.DeliveryQueryParams> = {}, options?: ReadOptions) => get<C.DeliveryPage>('/deliveries/available', params, options),
    reviewRequired: (params: Params<C.DeliveryQueryParams> = {}, options?: ReadOptions) => get<C.DeliveryPage>('/deliveries/review-required', params, options),
    get: (id: string, options?: ReadOptions) => client.get<C.Delivery>(path(id), options),
    history: (id: string, params: Params<C.VolunteerQueryParams> = {}, options?: ReadOptions) => get<C.DeliveryHistoryPage>(path(id) + '/history', params, options),
    alternatives: (id: string, params: Params<C.VolunteerQueryParams> = {}, options?: ReadOptions) => get<C.DeliveryAlternativesPage>(path(id) + '/alternatives', params, options),
    perform: <K extends keyof Bodies>(id: string, action: K, body: Bodies[K], options: MutationOptions) => {
      if (!['claim', 'unclaim', 'pickup', 'start-transit', 'complete', 'fail', 'return', 'reassign'].includes(action)) throw new Error('Unsupported delivery action');
      return client.post<C.Delivery>(path(id) + '/' + action, body, options);
    },
  };
}
