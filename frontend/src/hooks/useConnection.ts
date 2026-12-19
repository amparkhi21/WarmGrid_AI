import { useEffect, useSyncExternalStore } from 'react';
import type { ConnectionStore } from '../api/connection';
export function useConnection(store: ConnectionStore) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => {
    void store.retry();
    const timer = window.setInterval(() => { void store.retry(); }, 30000);
    const online = () => { void store.retry(); };
    window.addEventListener('online', online);
    return () => { window.clearInterval(timer); window.removeEventListener('online', online); store.stop(); };
  }, [store]);
  return { state, retry: store.retry };
}
