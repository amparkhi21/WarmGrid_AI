/** Public entry point. Pass validated configuration and an optional token provider. */
export { createApiClient } from './api/client';
export type { ApiClient, RequestOptions } from './api/client';
export { ApiError } from './api/errors';
export { createServices } from './services';
