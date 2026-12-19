import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApiClient } from '../src/api/client.ts';
import { createHealthService } from '../src/services/health.ts';
import { createConnectionStore } from '../src/api/connection.ts';
import { ApiError } from '../src/api/errors.ts';
import { ConnectionIndicator, LoadingState, SkeletonLoader, ErrorState, EmptyState, WarningMessage, RetryButton } from '../src/components/ApiStates.tsx';

const healthy = { status: 'healthy', service: 'warmgrid-backend', version: '1.0.0' };
const config = { mode: 'api', apiBaseUrl: 'http://127.0.0.1:5000/api/v1', requestTimeoutMs: 1000 };
const response = data => new Response(JSON.stringify({ success: true, message: 'Health', data }));
const health = data => createHealthService(createApiClient(config, { fetch: async () => response(data) }));
const html = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));

test('health verification uses the inspected route and validates identity', async () => {
  const service = createHealthService(createApiClient(config, { fetch: async url => { assert.equal(url.pathname, '/api/v1/health'); return response(healthy); } }));
  assert.deepEqual((await service.check()).data, healthy);
  for (const invalid of [{}, { ...healthy, status: 'unhealthy' }, { ...healthy, service: 'other-service' }, { ...healthy, version: null }]) await assert.rejects(health(invalid).check(), e => e.code === 'INVALID_HEALTH');
});
test('connecting transitions to connected only after verified health', async () => {
  const store = createConnectionStore(health(healthy), true), states = [];
  const unsubscribe = store.subscribe(() => states.push(store.getSnapshot().status));
  assert.equal(store.getSnapshot().status, 'connecting'); await store.retry();
  assert.deepEqual(states, ['connecting', 'connected']); assert.ok(store.getSnapshot().checkedAt); unsubscribe(); store.stop();
});
test('failure is unavailable and explicit retry recovers', async () => {
  let tries = 0;
  const store = createConnectionStore({ check: async () => { if (++tries === 1) throw new ApiError('network', 'NETWORK_ERROR', 'Cannot reach backend'); return { data: healthy }; } }, true);
  await store.retry(); assert.equal(store.getSnapshot().status, 'unavailable');
  assert.match(html(ConnectionIndicator, { state: store.getSnapshot(), onRetry: () => {} }), /Backend unavailable.*Retry/s);
  await store.retry(); assert.equal(store.getSnapshot().status, 'connected'); assert.equal(tries, 2); store.stop();
});
test('mock mode never fakes connectivity or sends health requests', async () => {
  let count = 0; const store = createConnectionStore({ check: async () => { count++; } }, false);
  await store.retry(); assert.equal(store.getSnapshot().status, 'mock'); assert.equal(count, 0);
  assert.match(html(ConnectionIndicator, { state: store.getSnapshot(), onRetry: () => {} }), /Local mock mode/);
});
test('stopped requests cannot update state after unmount', async () => {
  let resolve; const store = createConnectionStore({ check: () => new Promise(r => { resolve = r; }) }, true);
  const pending = store.retry(); store.stop(); resolve({ data: healthy }); await pending;
  assert.equal(store.getSnapshot().status, 'connecting');
});
test('superseded requests cannot overwrite the newest retry', async () => {
  const resolvers = []; const store = createConnectionStore({ check: () => new Promise(resolve => resolvers.push(resolve)) }, true);
  const first = store.retry(), second = store.retry(); resolvers[1]({ data: healthy }); await second;
  resolvers[0]({ data: healthy }); await first; assert.equal(store.getSnapshot().status, 'connected'); store.stop();
});
test('reusable loading and skeleton states are announced', () => {
  assert.match(html(LoadingState, {}), /role="status".*Loading data/s);
  assert.match(html(SkeletonLoader, { rows: 2 }), /aria-busy="true"/);
});
test('error state contains a safe reference and retry control', () => {
  const markup = html(ErrorState, { error: new ApiError('http', 'CONFLICT', 'Refresh the record.', 409, 'request-1'), onRetry: () => {} });
  assert.match(markup, /role="alert"/); assert.match(markup, /request-1/); assert.match(markup, /Retry/);
});
test('empty and warning states have accessible text', () => {
  assert.match(html(EmptyState, { title: 'No shelters' }), /No shelters/);
  assert.match(html(WarningMessage, { children: 'Partial inputs' }), /role="note".*Partial inputs/s);
  assert.match(html(RetryButton, { onRetry: () => {}, busy: true }), /disabled=""/);
});
