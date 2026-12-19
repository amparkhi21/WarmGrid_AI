export type DataMode = 'mock' | 'api';
export interface AppConfig { mode: DataMode; apiBaseUrl: string; requestTimeoutMs: number }
export class ConfigurationError extends Error {
  constructor(public readonly field: string) { super(`Invalid or missing ${field}. Check frontend environment configuration.`); this.name = 'ConfigurationError'; }
}
export function validateApiBaseUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new ConfigurationError('VITE_API_BASE_URL');
  try {
    const url = new URL(value.trim());
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (!(url.protocol === 'https:' || (url.protocol === 'http:' && local)) || url.username || url.password || url.search || url.hash || url.pathname.replace(/\/$/, '') !== '/api/v1') throw new Error();
    return url.href.replace(/\/$/, '');
  } catch { throw new ConfigurationError('VITE_API_BASE_URL'); }
}
export function loadConfig(env: Record<string, unknown>): AppConfig {
  const mode = env.VITE_DATA_MODE ?? 'mock';
  if (mode !== 'mock' && mode !== 'api') throw new ConfigurationError('VITE_DATA_MODE');
  const base = env.VITE_API_BASE_URL;
  const apiBaseUrl = base === undefined && mode === 'mock' ? 'http://127.0.0.1:5000/api/v1' : validateApiBaseUrl(base);
  const rawTimeout = env.VITE_API_TIMEOUT_MS ?? '10000';
  const requestTimeoutMs = Number(rawTimeout);
  if (!/^[0-9]+$/.test(String(rawTimeout)) || !Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 120000) throw new ConfigurationError('VITE_API_TIMEOUT_MS');
  return { mode, apiBaseUrl, requestTimeoutMs };
}
