export type ErrorKind = 'http' | 'network' | 'timeout' | 'cancelled' | 'invalid-response' | 'configuration' | 'mode';
const messages: Record<number, string> = {
  400: 'The request could not be accepted. Check your input.', 401: 'Sign in to continue.',
  403: 'You do not have permission for this action.', 404: 'The requested resource is unavailable.',
  409: 'This record changed or conflicts with the current state. Refresh before trying again.',
  413: 'The request or response is too large.', 422: 'Some information is invalid or incomplete.',
  429: 'Too many requests. Please wait before trying again.', 500: 'The backend could not complete the request.',
  502: 'A backend dependency returned an invalid response.', 503: 'The backend service is temporarily unavailable.',
  504: 'The backend took too long to respond.',
};
export class ApiError extends Error {
  constructor(public readonly kind: ErrorKind, public readonly code: string, message: string,
    public readonly status?: number, public readonly requestId?: string, public readonly retryAfter?: string) {
    super(message); this.name = 'ApiError';
  }
}
export const httpMessage = (status: number) => messages[status] ?? 'The request could not be completed.';
export function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
export function safeRequestId(value: unknown): string | undefined { return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value) ? value : undefined; }
