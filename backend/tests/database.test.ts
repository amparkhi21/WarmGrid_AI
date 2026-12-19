import { describe, expect, it } from 'vitest';
import { buildDemoData } from '../src/database/demo-data';
import { localConfiguration } from '../src/database/local';
import { assertLocalEndpoint } from '../src/config/local-endpoint';
import { createDynamoDBDocumentClient } from '../src/config/dynamodb';
import { loadEnvironment } from '../src/config/env';
import { entitySchemas, inventorySchema, parseEntity, quantitySchema } from '../src/models/entities';
import { toFrontendDelivery, toFrontendDonation, toFrontendShelter } from '../src/integrations/frontend-dto';

describe('database safety and model validation', () => {
  it.each(['https://dynamodb.ap-south-1.amazonaws.com', 'http://dynamodb.us-east-1.amazonaws.com',
    'http://127.0.0.1.evil.example:8000', 'https://localhost:8000', 'http://192.168.1.10:8000',
    'http://localhost:8000/path', 'http://localhost:8000?redirect=aws', 'http://x:y@localhost:8000'])('rejects unsafe endpoint %s', (endpoint) => {
    expect(() => assertLocalEndpoint(endpoint)).toThrow();
    expect(() => localConfiguration({ DYNAMODB_ENDPOINT: endpoint })).toThrow();
  });
  it.each(['http://localhost:8000', 'http://127.0.0.1:8001', 'http://[::1]:8000'])('allows loopback %s', (endpoint) => {
    expect(assertLocalEndpoint(endpoint)).toBeTruthy();
  });
  it('rejects local scripts and local endpoints in production', () => {
    expect(() => localConfiguration({ NODE_ENV: 'production' })).toThrow();
    expect(() => loadEnvironment({ NODE_ENV: 'production', DYNAMODB_ENDPOINT: 'http://localhost:8000' })).toThrow();
  });
  it.each(['0', '65536', 'x'])('rejects invalid local port %s', (port) => {
    expect(() => localConfiguration({ DYNAMODB_LOCAL_PORT: port })).toThrow();
  });
  it('uses dummy credentials only for the local endpoint, ignoring cloud keys', async () => {
    const client = createDynamoDBDocumentClient(localConfiguration({ AWS_ACCESS_KEY_ID: 'not-used', AWS_SECRET_ACCESS_KEY: 'not-used' }));
    try {
      const credentials = await client.config.credentials();
      expect(credentials.accessKeyId).toBe('LOCALONLY');
      expect(credentials.secretAccessKey).toBe('LOCALONLY');
    } finally { client.destroy(); }
  });
  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '5', null])('rejects invalid quantity %s', (quantity) => {
    expect(quantitySchema.safeParse(quantity).success).toBe(false);
  });
  it('validates all 63 deterministic synthetic records and every entity schema', () => {
    const records = buildDemoData();
    expect(records).toHaveLength(63);
    expect(new Set(records.map((r) => r.type)).size).toBe(Object.keys(entitySchemas).length);
    for (const record of records) {
      expect(parseEntity(record.type, record.entity).isDemo).toBe(true);
    }
    expect(buildDemoData()).toEqual(records);
  });
  it('rejects unbalanced inventory and noncanonical duplicate inventory IDs', () => {
    const stock = buildDemoData().find((r) => r.type === 'Inventory')!.entity;
    expect(inventorySchema.safeParse({ ...stock, availableQuantity: -1 }).success).toBe(false);
    expect(inventorySchema.safeParse({ ...stock, receivedQuantity: 9999 }).success).toBe(false);
    expect(inventorySchema.safeParse({ ...stock, id: 'another-stock-id' }).success).toBe(false);
  });
  it('projects the inspected frontend shapes and preserves status casing', () => {
    const shelter = parseEntity('Shelter', buildDemoData().find((r) => r.type === 'Shelter')!.entity);
    const delivery = parseEntity('Delivery', buildDemoData().find((r) => r.type === 'Delivery')!.entity);
    const donation = parseEntity('Donation', buildDemoData().find((r) => r.type === 'Donation')!.entity);
    const centre = parseEntity('CollectionCentre', buildDemoData().find((r) => r.type === 'CollectionCentre')!.entity);
    expect(Object.keys(toFrontendShelter(shelter))).toEqual(['id', 'name', 'area', 'people', 'needed', 'received', 'temp', 'risk', 'lat', 'lng']);
    expect(toFrontendDelivery(delivery, shelter)).toEqual({ id: delivery.id, shelter: shelter.name, quantity: 80, status: 'Pending', volunteer: 'Unassigned' });
    expect(toFrontendDonation(donation, centre).centre).toBe(centre.name);
    expect(() => toFrontendDelivery(delivery, { ...shelter, organizationId: 'another' })).toThrow();
  });
});
