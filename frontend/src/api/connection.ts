import { ApiError } from './errors';
import type { HealthService } from '../services/health';
export type ConnectionState =
  | { status: 'mock' | 'connecting'; checkedAt?: never; error?: never }
  | { status: 'connected'; checkedAt: string; error?: never }
  | { status: 'unavailable'; checkedAt: string; error: ApiError };

export function createConnectionStore(health: HealthService, enabled: boolean) {
  let state: ConnectionState = { status: enabled ? 'connecting' : 'mock' };
  let active: AbortController | undefined;
  const listeners = new Set<() => void>();
  const update = (next: ConnectionState) => { state = next; listeners.forEach(l => l()); };
  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async retry() {
      if (!enabled) return;
      active?.abort();
      const controller = new AbortController(); active = controller;
      update({ status: 'connecting' });
      try {
        await health.check({ signal: controller.signal });
        if (active === controller && !controller.signal.aborted) update({ status: 'connected', checkedAt: new Date().toISOString() });
      } catch (error) {
        if (active === controller && !controller.signal.aborted) update({ status: 'unavailable', checkedAt: new Date().toISOString(), error: error instanceof ApiError ? error : new ApiError('network', 'HEALTH_UNAVAILABLE', 'Cannot verify the backend connection.') });
      }
    },
    stop() { active?.abort(); active = undefined; },
  };
}
export type ConnectionStore = ReturnType<typeof createConnectionStore>;
