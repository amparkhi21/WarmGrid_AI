import type { ApiClient, RequestOptions } from '../api/client';
import { ApiError, isRecord } from '../api/errors';
import type { Health } from '../types/api';

export function createHealthService(client: ApiClient) {
  return { async check(options?: RequestOptions) {
    const response = await client.get<Health>('/health', options);
    const data: unknown = response.data;
    if (!isRecord(data) || data.status !== 'healthy' || data.service !== 'warmgrid-backend' || typeof data.version !== 'string' || !data.version) throw new ApiError('invalid-response', 'INVALID_HEALTH', 'The backend health response could not be verified.', response.status, response.requestId);
    return response;
  } };
}
export type HealthService = ReturnType<typeof createHealthService>;
