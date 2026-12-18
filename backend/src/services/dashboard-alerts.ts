import type { AuthContext } from '../auth/types';
import type { Environment } from '../config/env';
import type { DashboardAlert, DashboardIntelligence, ShelterCard } from '../integrations/dashboard-dto';
import type { AnalyticsQuery } from '../validators/dashboard';
import type { DashboardData } from './dashboard-data';
import { requestFingerprint } from './donation-service';
import { allocationReviews } from './allocation-calculations';
import { deliveryReview, deliveryStatus } from './delivery-calculations';
import { lowStockThreshold, selectedDeliveries, selectedDonations } from './impact-calculations';

export function generateAlerts(data: DashboardData, actor: AuthContext, q: AnalyticsQuery, cards: ShelterCard[], config: Environment, intelligence?: DashboardIntelligence): DashboardAlert[] {
  const items = new Map<string, DashboardAlert>(), evaluatedAt = new Date().toISOString();
  const add = (category: DashboardAlert['category'], severity: DashboardAlert['severity'], title: string, description: string, entity: DashboardAlert['entity'], sourceUpdatedAt: string | null, resourceType: DashboardAlert['resourceType'] = null,
    occurredAt: string | null = null, source: DashboardAlert['dataSource'] = 'DATABASE', freshness: DashboardAlert['freshness'] = 'CURRENT_MULTI_READ') => {
    const id = requestFingerprint([actor.organizationId, actor.role, actor.role === 'NGO_ADMIN' ? null : actor.userId, category, entity, resourceType]);
    const stock = entity.type === 'Inventory' ? data.records.Inventory.find(i => i.id === entity.id) : undefined;
    const href = entity.type === 'AIService' ? '/api/v1/dashboard/ai' : stock ? `/api/v1/inventory?collectionCentreId=${stock.collectionCentreId}&resourceType=${stock.resourceType}` : `/api/v1/${({ Shelter: 'shelters', CollectionCentre: 'collection-centres', Inventory: 'inventory', Donation: 'donations', Allocation: 'allocations', Delivery: 'deliveries', Volunteer: 'volunteers' } as const)[entity.type]}/${entity.id}`;
    items.set(id, { id, category, severity, title, description, entity, resourceType, nextAction: { label: 'Review the current record', href }, occurredAt, sourceUpdatedAt, evaluatedAt, dataSource: source, freshness });
  };
  if (actor.role === 'NGO_ADMIN') for (const i of data.records.Inventory.filter(i => i.status === 'ACTIVE' && (!q.resourceType || i.resourceType === q.resourceType) && (!q.collectionCentreId || i.collectionCentreId === q.collectionCentreId) && !q.shelterId)) {
    const threshold = lowStockThreshold(config, i);
    if (i.availableQuantity <= threshold) add(i.availableQuantity === 0 ? 'OUT_OF_STOCK' : 'LOW_INVENTORY', i.availableQuantity === 0 ? 'HIGH' : 'MEDIUM', i.availableQuantity === 0 ? 'Resource out of stock' : 'Low available inventory',
      `Available count ${i.availableQuantity}; configured threshold ${threshold}. Reserved stock is excluded.`, { type: 'Inventory', id: i.id }, i.updatedAt, i.resourceType);
  }
  if (['NGO_ADMIN', 'SHELTER_MANAGER'].includes(actor.role)) for (const s of cards.filter(s => s.status === 'ACTIVE')) {
    const stored = data.records.Shelter.find(r => r.id === s.id)!;
    for (const r of s.requirements) if (r.netUnmetDemand > 0 || !r.commitmentConsistent) add('UNFULFILLED_REQUIREMENTS', 'HIGH', 'Shelter requirements need attention',
      r.commitmentConsistent ? `Physical shortage ${r.physicalShortage}; confirmed incoming ${r.confirmedIncomingQuantity}; remaining demand ${r.netUnmetDemand}.` : 'Commitments require review; shortage totals may be incomplete.', { type: 'Shelter', id: s.id }, stored.updatedAt, r.resourceType);
    const reviews = allocationReviews(stored, data.records.Allocation, data.records.Delivery);
    for (const a of data.records.Allocation.filter(a => a.shelterId === s.id && (!q.resourceType || a.resourceType === q.resourceType) && (!q.collectionCentreId || a.collectionCentreId === q.collectionCentreId))) {
      if (a.status === 'PROPOSED' && actor.role === 'NGO_ADMIN') add('PENDING_ALLOCATION_APPROVAL', 'MEDIUM', 'Allocation awaiting approval', 'An explicit NGO approval is required before stock reservation.', { type: 'Allocation', id: a.id }, a.updatedAt, a.resourceType, a.createdAt);
      if (reviews.get(a.id)?.reviewRequired) add('ALLOCATION_REVIEW_REQUIRED', 'HIGH', 'Allocation requires review', reviews.get(a.id)!.explanation, { type: 'Allocation', id: a.id }, a.updatedAt, a.resourceType);
    }
  }
  if (actor.role === 'DONOR' || actor.role === 'NGO_ADMIN') for (const d of selectedDonations(data, q).filter(d => (actor.role !== 'DONOR' || d.donorId === actor.userId) && ['PENDING', 'PLEDGED'].includes(d.status))) add('PENDING_DONATION_RECEIPT', 'INFO', 'Donation awaiting receipt', 'This donation is not available inventory until authorized receipt.', { type: 'Donation', id: d.id }, d.updatedAt, d.resourceType, d.createdAt);
  const assignedShelters = new Set(cards.map(s => s.id)), volunteerIds = data.records.Volunteer.filter(v => v.userId === actor.userId).map(v => v.id);
  for (const d of selectedDeliveries(data, q)) {
    if (actor.role === 'DONOR' || actor.role === 'SHELTER_MANAGER' && !assignedShelters.has(d.shelterId) || actor.role === 'VOLUNTEER' && !volunteerIds.includes(d.volunteerId ?? '')) continue;
    const status = deliveryStatus(d);
    if (status === 'FAILED') add('FAILED_DELIVERY', 'HIGH', 'Delivery failed with stock in custody', 'Keep the physical bundle in custody and follow the authorized return workflow.', { type: 'Delivery', id: d.id }, d.updatedAt, d.resourceType, d.failedAt ?? null);
    if (status === 'RETURNED') add('RETURNED_DELIVERY', 'INFO', 'Delivery returned', 'Physical stock was returned through the authoritative workflow.', { type: 'Delivery', id: d.id }, d.updatedAt, d.resourceType, d.returnedAt ?? null);
    const a = data.records.Allocation.find(a => a.id === d.allocationId), s = data.records.Shelter.find(s => s.id === d.shelterId), c = data.records.CollectionCentre.find(c => c.id === d.collectionCentreId);
    const review = a && s && c ? deliveryReview(d, a, s, c, data.records.Allocation, data.records.Delivery).reviewRequired : true;
    if (!['DELIVERED', 'RETURNED', 'CANCELLED'].includes(status) && (review || d.expectedArrivalAt && Date.parse(d.expectedArrivalAt) < Date.now())) add('DELIVERY_ATTENTION', 'HIGH', 'Delivery needs operational review', 'Review current destination requirements, custody and recorded arrival timing; no rerouting is automatic.', { type: 'Delivery', id: d.id }, d.updatedAt, d.resourceType);
  }
  if (intelligence && ['NGO_ADMIN', 'SHELTER_MANAGER'].includes(actor.role)) {
    if (['UNAVAILABLE', 'DISABLED'].includes(intelligence.availability) || intelligence.failures.length) add('AI_ENGINE_UNAVAILABLE', intelligence.availability === 'DISABLED' ? 'INFO' : 'MEDIUM', 'AI intelligence is not fully available', `AI status: ${intelligence.availability}. Operational records remain available.`, { type: 'AIService', id: 'configured-service' }, null, null, null, 'CONFIGURATION', 'UNKNOWN');
    for (const risk of intelligence.risks) {
      if (risk.riskScore !== null && ['Critical', 'High'].includes(risk.riskLevel ?? '')) add(risk.riskLevel === 'Critical' ? 'CRITICAL_SHELTER_RISK' : 'HIGH_SHELTER_RISK', risk.riskLevel === 'Critical' ? 'CRITICAL' : 'HIGH', `${risk.provisional ? 'Provisional ' : ''}${risk.riskLevel} winter risk`,
        `Assessed score ${risk.riskScore}. ${risk.provisional ? 'Provisional data requires manual verification.' : 'Review current shelter needs.'}`, { type: 'Shelter', id: risk.shelterId }, risk.calculatedAt, null, null, 'AI_ENGINE', risk.weather?.isStale ? 'STALE' : 'CURRENT_MULTI_READ');
      if (risk.weather?.isStale) add('STALE_WEATHER', 'MEDIUM', 'Weather information is stale', 'Refresh weather before making operational decisions.', { type: 'Shelter', id: risk.shelterId }, risk.weather.observedAt, null, null, 'AI_ENGINE', 'STALE');
      if (risk.weather && (risk.weather.coverageComplete === false || risk.weather.currentTemperature !== null && risk.weather.currentTemperature <= config.DASHBOARD_COLD_WARNING_C)) add('WEATHER_WARNING', 'HIGH', 'Winter weather requires attention', 'Recorded weather crosses the configured cold-warning threshold or has incomplete forecast coverage; consult the assessment.', { type: 'Shelter', id: risk.shelterId }, risk.weather.observedAt, null, null, 'AI_ENGINE', risk.weather.isStale ? 'STALE' : 'CURRENT_MULTI_READ');
    }
  }
  const rank = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 };
  const orderTime = (a: DashboardAlert) => a.occurredAt ?? (a.dataSource === 'DATABASE' ? a.sourceUpdatedAt : null) ?? '';
  return [...items.values()].sort((a, b) => rank[a.severity] - rank[b.severity] || orderTime(b).localeCompare(orderTime(a)) || a.id.localeCompare(b.id));
}
