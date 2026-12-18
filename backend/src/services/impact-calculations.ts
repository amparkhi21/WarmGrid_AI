import type { Environment } from '../config/env';
import { resourceTypeSchema, type Donation, type Inventory, type ResourceType } from '../models/entities';
import type { InventoryReport, ReportMetric, ShelterCard } from '../integrations/dashboard-dto';
import type { AnalyticsQuery } from '../validators/dashboard';
import { calculateShortages, safeQuantitySum } from './management-calculations';
import { allocationReviews, commitmentIntegrity, requirementRevision } from './allocation-calculations';
import { deliveryStatus } from './delivery-calculations';
import type { DashboardData } from './dashboard-data';
import { toFrontendShelter } from '../integrations/frontend-dto';
import { withinPeriod, type ReportingPeriod } from './reporting-period';

export function metric(numerator: number | null, denominator: number | null, basis: string, reason: string | null = null, unit: ReportMetric['unit'] = 'PERCENT', excludedCount = 0): ReportMetric {
  const unavailable = reason ?? (numerator === null || denominator === null ? 'INSUFFICIENT_DATA' : denominator === 0 ? 'ZERO_DENOMINATOR' : null);
  const value = unavailable ? null : unit === 'PERCENT' ? Math.round(numerator! / denominator! * 10000) / 100 : numerator! / denominator!;
  return { value, numerator, denominator, unit, basis, reason: unavailable, completeness: unavailable ? 'UNAVAILABLE' : 'COMPLETE_WITHIN_SCOPE', excludedCount };
}
export const selectedResources = (q: Pick<AnalyticsQuery, 'resourceType'>) => q.resourceType ? [q.resourceType] : [...resourceTypeSchema.options];
export function lowStockThreshold(config: Environment, i: Inventory) {
  return config.INVENTORY_LOW_STOCK_OVERRIDES?.[`${i.collectionCentreId}:${i.resourceType}`] ?? config.INVENTORY_LOW_STOCK_OVERRIDES?.[i.resourceType] ?? config.INVENTORY_LOW_STOCK_DEFAULT ?? 10;
}
export function inventoryReport(data: DashboardData, query: Pick<AnalyticsQuery, 'resourceType' | 'collectionCentreId' | 'shelterId'>, config: Environment): InventoryReport {
  if (query.shelterId) return { available: false, reason: 'SHELTER_STOCK_ATTRIBUTION_NOT_RECORDED', totals: null, freelyAvailable: null, byResource: [], buckets: [] };
  const rows = data.records.Inventory.filter(i => (!query.resourceType || i.resourceType === query.resourceType) && (!query.collectionCentreId || i.collectionCentreId === query.collectionCentreId));
  const totals = (items: Inventory[]) => ({ received: safeQuantitySum(items.map(i => i.receivedQuantity)), available: safeQuantitySum(items.map(i => i.availableQuantity)),
    reserved: safeQuantitySum(items.map(i => i.reservedQuantity)), inTransit: safeQuantitySum(items.map(i => i.inTransitQuantity)), distributed: safeQuantitySum(items.map(i => i.distributedQuantity)) });
  return { available: true, reason: null, totals: totals(rows), freelyAvailable: safeQuantitySum(rows.filter(i => i.status === 'ACTIVE' && data.records.CollectionCentre.some(c => c.id === i.collectionCentreId && c.status === 'ACTIVE')).map(i => i.availableQuantity)), byResource: selectedResources(query).map(resourceType => {
    const items = rows.filter(i => i.resourceType === resourceType), t = totals(items);
    return { resourceType, unit: 'RECORDED_CATEGORY_COUNT', totals: t, bucketCount: items.length,
      distributionRate: metric(t.distributed, t.received, 'CURRENT_INVENTORY_DISTRIBUTED_DIVIDED_BY_RECEIVED', resourceType === 'OTHER' ? 'OTHER_UNIT_COMPATIBILITY_UNKNOWN' : null) };
  }), buckets: rows.toSorted((a, b) => a.id.localeCompare(b.id)).map(i => ({ inventoryId: i.id, centreId: i.collectionCentreId, resourceType: i.resourceType, status: i.status, version: i.version,
    totals: totals([i]), lowStockThreshold: lowStockThreshold(config, i), lowStock: i.status === 'ACTIVE' && i.availableQuantity <= lowStockThreshold(config, i) })) };
}
export function shelterCards(data: DashboardData, query: Pick<AnalyticsQuery, 'shelterId' | 'resourceType'>): ShelterCard[] {
  return data.records.Shelter.filter(s => !query.shelterId || s.id === query.shelterId).toSorted((a, b) => a.id.localeCompare(b.id)).map(s => {
    const known = new Set(s.requirements?.map(r => r.resourceType) ?? []); known.add('BLANKET');
    const shortages = calculateShortages(s, data.records.Allocation, data.records.Delivery).filter(r => known.has(r.resourceType) && (!query.resourceType || query.resourceType === r.resourceType));
    const work = data.records.Delivery.filter(d => d.shelterId === s.id && (!query.resourceType || d.resourceType === query.resourceType));
    const reviews = allocationReviews(s, data.records.Allocation, data.records.Delivery);
    return { ...toFrontendShelter(s), status: s.status, version: s.version, requirementVersion: requirementRevision(s), riskSource: 'STORED_UNVERIFIED', temperatureSource: 'STORED_UNVERIFIED',
      requirements: shortages.map(r => ({ ...r, commitmentConsistent: commitmentIntegrity(s, data.records.Allocation, data.records.Delivery, r.resourceType) })),
      missingResources: selectedResources(query).filter(r => !known.has(r)), incomingDeliveryCount: work.filter(d => !['DELIVERED', 'RETURNED', 'CANCELLED'].includes(deliveryStatus(d))).length,
      completedDeliveryCount: work.filter(d => deliveryStatus(d) === 'DELIVERED').length, reviewRequired: [...reviews.values()].some(r => r.reviewRequired) };
  });
}
export function demandImpact(cards: ShelterCard[], query: Pick<AnalyticsQuery, 'resourceType' | 'collectionCentreId'>) {
  const active = cards.filter(s => s.status === 'ACTIVE');
  return selectedResources(query).map(resourceType => {
    const rows = active.flatMap(s => s.requirements.filter(r => r.resourceType === resourceType)), eligible = rows.filter(r => r.requiredQuantity > 0);
    const missing = active.filter(s => s.missingResources.includes(resourceType)).length;
    const inconsistent = rows.some(r => !r.commitmentConsistent);
    const required = safeQuantitySum(rows.map(r => r.requiredQuantity)), fulfilled = safeQuantitySum(rows.map(r => Math.min(r.availableQuantity, r.requiredQuantity)));
    const reason = query.collectionCentreId ? 'CENTRE_DEMAND_ATTRIBUTION_NOT_RECORDED' : resourceType === 'OTHER' ? 'OTHER_UNIT_COMPATIBILITY_UNKNOWN' : missing ? 'MISSING_RESOURCE_REQUIREMENTS' : null;
    return { resourceType, unit: 'RECORDED_CATEGORY_COUNT' as const, required, fulfilled, physicalShortage: safeQuantitySum(rows.map(r => r.physicalShortage)),
      confirmedIncoming: safeQuantitySum(rows.map(r => r.confirmedIncomingQuantity)), outstandingDemand: safeQuantitySum(rows.map(r => r.netUnmetDemand)), missingShelterCount: missing,
      fulfilment: metric(fulfilled, required, 'CAPPED_PHYSICAL_AVAILABILITY_DIVIDED_BY_CURRENT_REQUIRED', reason),
      shelterCoverage: metric(eligible.filter(r => r.physicalShortage === 0).length, eligible.length, 'ACTIVE_SHELTERS_WITH_KNOWN_POSITIVE_RESOURCE_REQUIREMENT', reason ?? (inconsistent ? 'COMMITMENT_REVIEW_REQUIRED' : null)) };
  });
}
export function donationSummary(rows: Donation[], query: Pick<AnalyticsQuery, 'resourceType'>) {
  return { counts: { total: rows.length, pending: rows.filter(d => ['PENDING', 'PLEDGED'].includes(d.status)).length, pledged: rows.filter(d => d.status === 'PLEDGED').length,
    received: rows.filter(d => d.status === 'RECEIVED').length, cancelled: rows.filter(d => d.status === 'CANCELLED').length },
    receivedByResource: selectedResources(query).map(resourceType => ({ resourceType, quantity: safeQuantitySum(rows.filter(d => d.resourceType === resourceType && d.status === 'RECEIVED').map(d => d.quantity)), unit: 'RECORDED_CATEGORY_COUNT' as const })) };
}
export function deliveryCounts(rows: DashboardData['records']['Delivery']) {
  return Object.fromEntries(['PENDING', 'CLAIMED', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'FAILED', 'RETURNED', 'CANCELLED'].map(status => [status.replace(/_([A-Z])/g, (_, c: string) => c).toLowerCase(), rows.filter(d => deliveryStatus(d) === status).length]));
}
export function selectedDonations(data: DashboardData, q: Pick<AnalyticsQuery, 'resourceType' | 'collectionCentreId'>) { return data.records.Donation.filter(d => (!q.resourceType || d.resourceType === q.resourceType) && (!q.collectionCentreId || d.collectionCentreId === q.collectionCentreId)); }
export function selectedDeliveries(data: DashboardData, q: Pick<AnalyticsQuery, 'resourceType' | 'collectionCentreId' | 'shelterId'>) { return data.records.Delivery.filter(d => (!q.resourceType || d.resourceType === q.resourceType) && (!q.collectionCentreId || d.collectionCentreId === q.collectionCentreId) && (!q.shelterId || d.shelterId === q.shelterId)); }
export function workflowImpact(data: DashboardData, q: AnalyticsQuery, period: ReportingPeriod) {
  const deliveries = selectedDeliveries(data, q), counts = deliveryCounts(deliveries), durations: number[] = [];
  const completed = deliveries.filter(d => deliveryStatus(d) === 'DELIVERED' && (!d.deliveredAt || withinPeriod(d.deliveredAt, period)));
  for (const d of completed) if (d.pickedUpAt && d.deliveredAt && Date.parse(d.deliveredAt) >= Date.parse(d.pickedUpAt)) durations.push(Date.parse(d.deliveredAt) - Date.parse(d.pickedUpAt));
  const donations = q.shelterId ? [] : selectedDonations(data, q), receipts = donations.filter(d => d.status === 'RECEIVED').length;
  return { deliverySuccessRate: metric(counts.delivered ?? 0, (counts.delivered ?? 0) + (counts.returned ?? 0), 'CURRENT_DELIVERED_DIVIDED_BY_DELIVERED_PLUS_RETURNED; FAILED_RETAINS_CUSTODY; CANCELLED_EXCLUDED'),
    averageDeliveryDuration: metric(durations.length ? safeQuantitySum(durations) : null, durations.length || null, 'RECORDED_PICKUP_TO_DELIVERY_FOR_COMPLETIONS_IN_PERIOD', completed.length > durations.length ? 'MISSING_OR_INVALID_DELIVERY_TIMESTAMPS' : null, 'MILLISECONDS', completed.length - durations.length),
    donationReceiptRate: metric(receipts, donations.filter(d => d.status !== 'CANCELLED').length, 'CURRENT_RECEIVED_DIVIDED_BY_NON_CANCELLED_DONATIONS', q.shelterId ? 'DONATION_TO_SHELTER_ATTRIBUTION_NOT_RECORDED' : null) };
}
