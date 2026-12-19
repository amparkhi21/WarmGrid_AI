import type { ApiClient, Query, RequestOptions } from '../api/client';
import { ApiError } from '../api/errors';
export type ReadOptions = Omit<RequestOptions, 'query' | 'idempotencyKey'>;
export type MutationOptions = ReadOptions & { idempotencyKey: string };
export type Params<T> = Partial<T>;
export function entityId(value: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new ApiError('configuration', 'INVALID_ID', 'Invalid resource identifier.');
  return value;
}
export function reader(client: ApiClient) {
  return <T>(path: string, query: object = {}, options?: ReadOptions) => client.get<T>(path, { ...options, query: query as Query });
}
