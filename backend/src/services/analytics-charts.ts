import type { Environment } from '../config/env';
import type { ReportChart, ShelterCard } from '../integrations/dashboard-dto';
import { resourceTypeSchema } from '../models/entities';
import type { AnalyticsQuery } from '../validators/dashboard';
import type { DashboardData } from './dashboard-data';
import { demandImpact, inventoryReport, selectedDeliveries, selectedDonations, selectedResources } from './impact-calculations';
import { bucketKey, periodBuckets, withinPeriod, type ReportingPeriod } from './reporting-period';
import { deliveryStatus } from './delivery-calculations';
import { matchingDelivery } from './allocation-calculations';
import { safeQuantitySum } from './management-calculations';

export function currentCharts(data: DashboardData, cards: ShelterCard[], q: AnalyticsQuery, config: Environment): ReportChart[] {
  const charts: ReportChart[] = [], inventory = inventoryReport(data, q, config);
  const chart = (id: string, title: string, labels: string[], series: ReportChart['series'], basis: string, unit: string, warnings: string[] = []): ReportChart => ({ id, title, labels, series, basis, unit, warnings, period: null, completeness: 'COMPLETE_WITHIN_SCOPE' });
  if (inventory.available) {
    charts.push(chart('inventory-distribution', 'Current inventory accounting', ['Available', 'Reserved', 'In transit', 'Distributed'], inventory.byResource.map(r => ({ name: r.resourceType, resourceType: r.resourceType,
      values: [r.totals.available, r.totals.reserved, r.totals.inTransit, r.totals.distributed], knownValues: null })), 'CURRENT_INVENTORY', 'RECORDED_CATEGORY_COUNT', ['Compare quantities only within a compatible resource category.']));
    const centres = data.records.CollectionCentre.filter(c => !q.collectionCentreId || c.id === q.collectionCentreId).toSorted((a, b) => a.id.localeCompare(b.id));
    charts.push(chart('centre-inventory', 'Available stock by collection centre', centres.map(c => c.name), selectedResources(q).map(resourceType => ({ name: resourceType, resourceType,
      values: centres.map(c => safeQuantitySum(inventory.buckets.filter(i => i.centreId === c.id && i.resourceType === resourceType && i.status === 'ACTIVE' && c.status === 'ACTIVE').map(i => i.totals.available))), knownValues: null })), 'ACTIVE_CENTRES_AND_ACTIVE_INVENTORY_ONLY', 'RECORDED_CATEGORY_COUNT'));
    const impact = demandImpact(cards, q);
    charts.push(chart('demand-versus-supply', 'Current demand and freely available supply', selectedResources(q), [
      { name: 'Net unmet demand', resourceType: null, values: impact.map(r => r.missingShelterCount || q.collectionCentreId ? null : r.outstandingDemand), knownValues: impact.map(r => r.outstandingDemand) },
      { name: 'Available supply', resourceType: null, values: selectedResources(q).map(r => safeQuantitySum(inventory.buckets.filter(i => i.resourceType === r && i.status === 'ACTIVE' && data.records.CollectionCentre.some(c => c.id === i.centreId && c.status === 'ACTIVE')).map(i => i.totals.available))), knownValues: null },
    ], 'CURRENT_RECORDED_REQUIREMENTS_AND_ACTIVE_STOCK', 'RECORDED_CATEGORY_COUNT', ['Missing resource requirements remain unknown.', 'Centre-filtered demand cannot be attributed to one source centre.']));
  }
  charts.push(chart('shelter-shortages', 'Current physical and remaining shelter shortages', cards.map(s => s.name), selectedResources(q).flatMap(resourceType => [
    { name: `${resourceType} physical`, resourceType, values: cards.map(s => s.requirements.find(r => r.resourceType === resourceType)?.physicalShortage ?? null), knownValues: null },
    { name: `${resourceType} net`, resourceType, values: cards.map(s => { const r = s.requirements.find(r => r.resourceType === resourceType); return r?.commitmentConsistent ? r.netUnmetDemand : null; }), knownValues: null },
  ]), 'CURRENT_REQUIREMENTS; INCOMING_SUBTRACTED_ONCE', 'RECORDED_CATEGORY_COUNT', ['Null means missing requirements or commitments requiring review.']));
  const levels = ['Critical', 'High', 'Moderate', 'Low'];
  charts.push(chart('stored-risk-distribution', 'Stored shelter risk labels', levels, [{ name: 'Shelters', resourceType: null, values: levels.map(l => cards.filter(s => s.risk === l).length), knownValues: null }], 'STORED_UNVERIFIED_NOT_LIVE_AI', 'SHELTERS', ['Use /dashboard/ai for assessed winter risk.']));
  const allocationStatuses = ['PROPOSED', 'APPROVED', 'RESERVED', 'IN_TRANSIT', 'DELIVERED', 'REJECTED', 'CANCELLED'];
  const allocations = data.records.Allocation.filter(a => (!q.shelterId || a.shelterId === q.shelterId) && (!q.collectionCentreId || a.collectionCentreId === q.collectionCentreId) && (!q.resourceType || a.resourceType === q.resourceType));
  charts.push(chart('allocation-status', 'Current allocation statuses', allocationStatuses, [{ name: 'Allocations', resourceType: null, values: allocationStatuses.map(s => allocations.filter(a => a.status === s).length), knownValues: null }], 'CURRENT_ENTITY_STATE', 'ALLOCATIONS'));
  const deliveryStatuses = ['PENDING', 'CLAIMED', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'FAILED', 'RETURNED', 'CANCELLED'], deliveries = selectedDeliveries(data, q);
  charts.push(chart('delivery-status', 'Current delivery statuses', deliveryStatuses, [{ name: 'Deliveries', resourceType: null, values: deliveryStatuses.map(s => deliveries.filter(d => deliveryStatus(d) === s).length), knownValues: null }], 'CURRENT_ENTITY_STATE', 'DELIVERIES'));
  return charts.map(c => c.series.some(s => s.values.some(v => v === null)) ? { ...c, completeness: 'PARTIAL' } : c);
}
interface TimedQuantity { id: string; timestamp: string; resourceType: typeof resourceTypeSchema.options[number]; quantity: number }
export function trendCharts(data: DashboardData, q: AnalyticsQuery, period: ReportingPeriod): ReportChart[] {
  const labels = periodBuckets(period), donations = q.shelterId ? [] : selectedDonations(data, q), deliveries = selectedDeliveries(data, q);
  const created = donations.map(d => ({ id: d.id, timestamp: d.createdAt, resourceType: d.resourceType, quantity: 1 }));
  const received: TimedQuantity[] = []; let missingReceipts = 0;
  for (const d of donations.filter(d => d.status === 'RECEIVED')) {
    const ledger = [...new Map(data.movements.filter(m => m.donationId === d.id && m.movementType === 'DONATION_RECEIVED').map(m => [m.movementId, m])).values()];
    const timestamp = d.receivedAt ?? (ledger.length === 1 && ledger[0]!.quantity === d.quantity ? ledger[0]!.timestamp : undefined);
    if (!timestamp) missingReceipts++; else received.push({ id: d.id, timestamp, resourceType: d.resourceType, quantity: d.quantity });
  }
  const completed: TimedQuantity[] = [], distributed: TimedQuantity[] = []; let missingCompletions = 0;
  const allocations = new Map(data.records.Allocation.map(a => [a.id, a])), seenAllocations = new Set<string>();
  for (const d of deliveries.filter(d => deliveryStatus(d) === 'DELIVERED')) {
    const h = [...new Map(data.history.filter(h => h.deliveryId === d.id && h.event === 'DELIVERY_COMPLETED').map(h => [h.eventId, h])).values()];
    const m = [...new Map(data.movements.filter(m => m.deliveryId === d.id && m.movementType === 'DELIVERED').map(m => [m.movementId, m])).values()];
    const timestamp = d.deliveredAt ?? (h.length === 1 ? h[0]!.timestamp : m.length === 1 ? m[0]!.timestamp : undefined);
    if (!timestamp) { missingCompletions++; continue; }
    completed.push({ id: d.id, timestamp, resourceType: d.resourceType, quantity: 1 });
    const a = allocations.get(d.allocationId);
    if (a && a.status === 'DELIVERED' && matchingDelivery(a, d) && !seenAllocations.has(a.id)) { distributed.push({ id: a.id, timestamp, resourceType: d.resourceType, quantity: d.quantity }); seenAllocations.add(a.id); }
    else missingCompletions++;
  }
  const make = (id: string, title: string, rows: TimedQuantity[], missing: number, quantities: boolean, basis: string, unavailable = false): ReportChart => ({
    id, title, labels, unit: quantities ? 'RECORDED_CATEGORY_COUNT' : 'RECORDS', period, basis,
    series: (quantities ? selectedResources(q) : [null]).map(resourceType => {
      const knownValues = labels.map(label => safeQuantitySum(rows.filter(r => withinPeriod(r.timestamp, period) && bucketKey(r.timestamp, period.groupBy) === label && (!resourceType || r.resourceType === resourceType)).map(r => r.quantity)));
      return { name: resourceType ?? title, resourceType, values: knownValues.map(v => missing || unavailable ? null : v), knownValues };
    }), completeness: missing || unavailable ? 'PARTIAL' : 'COMPLETE_WITHIN_SCOPE', warnings: [
      'Only recorded current entities and corroborated event timestamps are included; this is not a historical inventory snapshot.',
      ...(missing ? [`${missing} relevant records lack reliable event timestamps or matching workflow data; knownValues is only a subtotal.`] : []),
      ...(unavailable ? ['Donations cannot be attributed to a destination shelter.'] : []),
    ],
  });
  return [make('donations-created', 'Donation records created', created, 0, false, 'CURRENT_RECORDS_GROUPED_BY_CREATED_AT', Boolean(q.shelterId)),
    make('donations-received', 'Donation quantities received', received, missingReceipts, true, 'RECORDED_RECEIPT_EVENTS', Boolean(q.shelterId)),
    make('deliveries-completed', 'Completed delivery records', completed, missingCompletions, false, 'RECORDED_COMPLETION_EVENTS'),
    make('resources-distributed', 'Distributed resource quantities', distributed, missingCompletions, true, 'VERIFIED_DELIVERY_ALLOCATION_PAIR; LEDGER_AND_HISTORY_NOT_ADDED_AGAIN')];
}
