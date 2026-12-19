import type { ReactNode } from 'react';
import { LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react';
import type { ApiError } from '../api/errors';
import type { ConnectionState } from '../api/connection';

export function RetryButton({ onRetry, busy = false }: { onRetry: () => void; busy?: boolean }) {
  return <button type="button" className="secondary" disabled={busy} onClick={onRetry}><RefreshCw size={15} aria-hidden="true"/>{busy ? 'Retrying…' : 'Retry'}</button>;
}
export function LoadingState({ label = 'Loading data…' }: { label?: string }) {
  return <div className="api-state" role="status" aria-live="polite"><LoaderCircle className="api-spinner" size={20} aria-hidden="true"/>{label}</div>;
}
export function SkeletonLoader({ rows = 3 }: { rows?: number }) {
  return <div className="api-skeleton" role="status" aria-label="Loading data" aria-busy="true">{Array.from({ length: Math.min(20, Math.max(1, rows)) }, (_, i) => <span key={i} aria-hidden="true"/>)}</div>;
}
export function ErrorState({ error, onRetry }: { error: Pick<ApiError, 'message' | 'requestId'>; onRetry?: () => void }) {
  return <div className="api-state api-error" role="alert"><TriangleAlert size={20} aria-hidden="true"/><div><p>{error.message}</p>{error.requestId && <small>Reference: {error.requestId}</small>}</div>{onRetry && <RetryButton onRetry={onRetry}/>}</div>;
}
export function EmptyState({ title = 'No records yet', children }: { title?: string; children?: ReactNode }) {
  return <div className="empty card" role="status"><h2>{title}</h2>{children && <p>{children}</p>}</div>;
}
export function WarningMessage({ children }: { children: ReactNode }) {
  return <div className="api-warning" role="note"><TriangleAlert size={17} aria-hidden="true"/><p>{children}</p></div>;
}
export function ConnectionIndicator({ state, onRetry }: { state: ConnectionState; onRetry: () => void }) {
  const labels = { mock: 'Local mock mode · Business data is demo data', connecting: 'Connecting to backend…', connected: 'Backend connected · Health verified', unavailable: 'Backend unavailable' };
  return <div className={'connection-bar connection-' + state.status}>
    <span role="status" aria-live="polite"><i aria-hidden="true"/>{labels[state.status]}{state.checkedAt && <small>Health checked {new Date(state.checkedAt).toLocaleTimeString()}</small>}</span>
    {state.status === 'unavailable' && <><span className="connection-detail">{state.error.message}</span><RetryButton onRetry={onRetry}/></>}
  </div>;
}
