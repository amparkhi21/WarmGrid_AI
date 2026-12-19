import { TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { Environment } from '../config/env';
import { assertLocalEndpoint } from '../config/local-endpoint';
import { shelterSchema, type Shelter } from '../models/entities';
import { EntityRepository } from '../repositories/entity-repository';
import { toItem } from '../repositories/keys';
import { requestFingerprint } from '../services/donation-service';
import { commitmentIntegrity } from '../services/allocation-calculations';
import { resourceTypeSchema } from '../models/entities';
import { buildDemoData, DEMO_ORGANIZATION_ID } from './demo-data';

// Fictional, opt-in teaching data, never estimates of actual residents or needs.
// Blanket totals and every already-recorded requirement remain authoritative.
export const DEMO_RISK_INPUTS = {
  'SH-101': { maxCapacity: 200, vulnerablePopulation: 65, quantities: [110, 100, 140, 180, 0] },
  'SH-102': { maxCapacity: 160, vulnerablePopulation: 50, quantities: [90, 85, 110, 145, 0] },
  'SH-103': { maxCapacity: 140, vulnerablePopulation: 35, quantities: [70, 65, 90, 120, 0] },
  'SH-104': { maxCapacity: 110, vulnerablePopulation: 30, quantities: [55, 50, 70, 95, 0] },
  'SH-105': { maxCapacity: 60, vulnerablePopulation: 10, quantities: [20, 20, 30, 40, 0] },
} as const;
const resources = ['JACKET', 'SWEATER', 'GLOVES', 'SOCKS', 'OTHER'] as const;

export function assertDemoRiskTarget(config: Environment) {
  if (config.NODE_ENV === 'production' || !config.DYNAMODB_ENDPOINT) throw new Error('Demo enrichment requires DynamoDB Local');
  if (new URL(assertLocalEndpoint(config.DYNAMODB_ENDPOINT)).port !== '8001') throw new Error('Demo enrichment requires DynamoDB Local port 8001');
}

export function planDemoRisk(before: Shelter): Shelter {
  const original = buildDemoData().find(r => r.type === 'Shelter' && r.entity.id === before.id)?.entity;
  const fictional = DEMO_RISK_INPUTS[before.id as keyof typeof DEMO_RISK_INPUTS];
  if (!original || !fictional || !before.isDemo || before.deletedAt || before.organizationId !== DEMO_ORGANIZATION_ID
    || !('lat' in original) || before.name !== original.name || before.lat !== original.lat || before.lng !== original.lng) {
    throw new Error(`Shelter ${before.id} is not an explicitly identified original demo shelter`);
  }
  // Do not silently adapt fiction to changed business records.
  if (before.people > (before.maxCapacity ?? fictional.maxCapacity)
    || (before.vulnerablePopulation ?? fictional.vulnerablePopulation) > before.people) {
    throw new Error(`Fictional enrichment is incompatible with current occupancy for ${before.id}`);
  }
  const requirements = before.requirements ? [...before.requirements] : [];
  if (!requirements.some(r => r.resourceType === 'BLANKET')) requirements.unshift({ resourceType: 'BLANKET', requiredQuantity: before.needed, availableQuantity: before.received });
  for (const [index, resourceType] of resources.entries()) {
    if (!requirements.some(r => r.resourceType === resourceType)) requirements.push({ resourceType, requiredQuantity: fictional.quantities[index]!, availableQuantity: 0 });
  }
  const after = shelterSchema.parse({ ...before, maxCapacity: before.maxCapacity ?? fictional.maxCapacity,
    vulnerablePopulation: before.vulnerablePopulation ?? fictional.vulnerablePopulation, requirements });
  if (requestFingerprint(after) === requestFingerprint(before)) return before;
  return shelterSchema.parse({ ...after, version: before.version + 1, updatedAt: new Date().toISOString(),
    requirementVersion: (before.requirementVersion ?? before.version) + 1 });
}

export async function enrichDemoRisk(client: DynamoDBDocumentClient, config: Environment, apply = false) {
  assertDemoRiskTarget(config);
  const repo = new EntityRepository(client, config.DYNAMODB_TABLE_NAME, DEMO_ORGANIZATION_ID, 'Shelter');
  const org = await new EntityRepository(client, config.DYNAMODB_TABLE_NAME, DEMO_ORGANIZATION_ID, 'Organization').get(DEMO_ORGANIZATION_ID);
  if (!org?.isDemo || org.status !== 'ACTIVE') throw new Error('An active, explicitly demo organization is required');
  const changes = [];
  const allocations = await new EntityRepository(client, config.DYNAMODB_TABLE_NAME, DEMO_ORGANIZATION_ID, 'Allocation').all();
  const deliveries = await new EntityRepository(client, config.DYNAMODB_TABLE_NAME, DEMO_ORGANIZATION_ID, 'Delivery').all();
  for (const id of Object.keys(DEMO_RISK_INPUTS)) {
    const before = await repo.get(id);
    if (!before) throw new Error(`Required demo shelter ${id} is missing; no records changed`);
    if (resourceTypeSchema.options.some(resource => !commitmentIntegrity(before, allocations, deliveries, resource))) {
      throw new Error(`Shelter ${id} has inconsistent commitments; no records changed`);
    }
    if (deliveries.some(d => d.shelterId === id && ['Delivered', 'DELIVERED'].includes(d.status)
      && d.resourceType !== 'BLANKET' && !before.requirements?.some(r => r.resourceType === d.resourceType))) {
      throw new Error(`Shelter ${id} has delivered stock without recorded resource totals; no stock is inferred`);
    }
    const after = planDemoRisk(before);
    changes.push({ id, changed: after !== before, before, after });
  }
  const changed = changes.filter(c => c.changed);
  if (apply && changed.length) await client.send(new TransactWriteCommand({ TransactItems: changed.map(({ before, after }) => ({ Put: {
    TableName: config.DYNAMODB_TABLE_NAME, Item: toItem('Shelter', after),
    ConditionExpression: '#version = :version AND isDemo = :demo AND attribute_not_exists(deletedAt)',
    ExpressionAttributeNames: { '#version': 'version' }, ExpressionAttributeValues: { ':version': before.version, ':demo': true },
  } })) }));
  return { fictional: true, mode: apply ? 'APPLY' : 'DRY_RUN', table: config.DYNAMODB_TABLE_NAME,
    changedCount: changed.length, changes };
}
