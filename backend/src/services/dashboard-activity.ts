import type { AuthContext } from '../auth/types';
import type { DashboardActivity } from '../integrations/dashboard-dto';
import type { AnalyticsQuery } from '../validators/dashboard';
import type { DashboardData } from './dashboard-data';
import { requestFingerprint } from './donation-service';
import { withinPeriod, type ReportingPeriod } from './reporting-period';

const actions = new Set(['DONATION_CREATED', 'DONATION_RECEIVED', 'DONATION_CANCELLED', 'STOCK_RESERVED', 'RESERVATION_RELEASED',
  'SHELTER_CREATED', 'SHELTER_UPDATED', 'SHELTER_REQUIREMENTS_UPDATED', 'REQUIREMENTS_UPDATED', 'SHELTER_REQUIREMENT_CHANGED',
  'ALLOCATION_CREATED', 'ALLOCATION_APPROVED', 'ALLOCATION_CANCELLED', 'ALLOCATION_REJECTED', 'VOLUNTEER_AVAILABILITY_UPDATED',
  'DELIVERY_CREATED', 'DELIVERY_CLAIMED', 'DELIVERY_UNCLAIMED', 'DELIVERY_PICKED_UP', 'DELIVERY_IN_TRANSIT', 'DELIVERY_CONFIRMATION_REQUESTED', 'DELIVERY_COMPLETED', 'DELIVERY_FAILED', 'DELIVERY_RETURNED', 'DELIVERY_REASSIGNED', 'DELIVERY_CANCELLED']);
export function activityTimeline(data: DashboardData, actor: AuthContext, q: AnalyticsQuery, period: ReportingPeriod): DashboardActivity[] {
  const result: DashboardActivity[] = [], unique = new Set<string>();
  const volunteers = data.records.Volunteer.filter(v => v.userId === actor.userId).map(v => v.id);
  const shelters = new Set(data.records.Shelter.filter(s => actor.role === 'NGO_ADMIN' || s.assignedManagerId === actor.userId).map(s => s.id));
  const permitted = (type: string, id: string) => {
    if (actor.role === 'NGO_ADMIN') return true;
    if (actor.role === 'DONOR') return type === 'Donation' && data.records.Donation.some(d => d.id === id && d.donorId === actor.userId);
    if (actor.role === 'VOLUNTEER') return type === 'Volunteer' ? volunteers.includes(id) : type === 'Delivery' && data.records.Delivery.some(d => d.id === id && volunteers.includes(d.volunteerId ?? ''));
    if (type === 'Shelter') return shelters.has(id);
    if (type === 'Delivery') return data.records.Delivery.some(d => d.id === id && shelters.has(d.shelterId));
    return type === 'Allocation' && data.records.Allocation.some(a => a.id === id && shelters.has(a.shelterId));
  };
  const matches = (type: string, id: string) => {
    const row = type === 'Donation' ? data.records.Donation.find(r => r.id === id) : type === 'Delivery' ? data.records.Delivery.find(r => r.id === id)
      : type === 'Allocation' ? data.records.Allocation.find(r => r.id === id) : type === 'Inventory' ? data.records.Inventory.find(r => r.id === id) : undefined;
    return (!q.resourceType || !!row && 'resourceType' in row && row.resourceType === q.resourceType)
      && (!q.shelterId || (type === 'Shelter' ? id === q.shelterId : !!row && 'shelterId' in row && row.shelterId === q.shelterId))
      && (!q.collectionCentreId || !!row && row.collectionCentreId === q.collectionCentreId);
  };
  const add = (item: DashboardActivity, allowed: boolean) => {
    if (!allowed || !actions.has(item.action) || !withinPeriod(item.occurredAt, period) || !matches(item.entity.type, item.entity.id)) return;
    const semantic = requestFingerprint([item.entity.type, item.entity.id, item.action, item.occurredAt]);
    if (unique.has(semantic)) return; unique.add(semantic); result.push(item);
  };
  const movementIds = new Set<string>();
  if (actor.role === 'NGO_ADMIN') for (const m of data.movements) {
    if (movementIds.has(m.movementId)) continue; movementIds.add(m.movementId);
    const action = ({ PICKED_UP: 'DELIVERY_PICKED_UP', DELIVERED: 'DELIVERY_COMPLETED', RETURNED: 'DELIVERY_RETURNED' } as Record<string, string>)[m.movementType] ?? m.movementType;
    const type = m.deliveryId ? 'Delivery' : m.donationId ? 'Donation' : m.allocationId ? 'Allocation' : 'Inventory';
    add({ id: requestFingerprint(['movement', m.movementId]), action, description: action.toLowerCase().replaceAll('_', ' '), entity: { type, id: m.deliveryId ?? m.donationId ?? m.allocationId ?? `${m.centreId}_${m.resourceType}` },
      occurredAt: m.timestamp, source: 'INVENTORY_MOVEMENT', resourceType: m.resourceType, quantity: m.quantity }, (!q.collectionCentreId || q.collectionCentreId === m.centreId) && (!q.resourceType || q.resourceType === m.resourceType));
  }
  const eventIds = new Set<string>();
  for (const h of data.history) {
    if (eventIds.has(h.eventId)) continue; eventIds.add(h.eventId);
    const allowed = actor.role === 'VOLUNTEER' ? volunteers.includes(h.volunteerId ?? '') : permitted('Delivery', h.deliveryId) && (actor.role !== 'SHELTER_MANAGER' || shelters.has(h.shelterId));
    add({ id: requestFingerprint(['history', h.eventId]), action: h.event, description: h.event.toLowerCase().replaceAll('_', ' '), entity: { type: 'Delivery', id: h.deliveryId },
      occurredAt: h.timestamp, source: 'DELIVERY_HISTORY', resourceType: null, quantity: null }, allowed);
  }
  const allowedTypes = new Set(['Shelter', 'CollectionCentre', 'Inventory', 'Donation', 'Allocation', 'Delivery', 'Volunteer']);
  for (const a of data.records.AuditLog) if (allowedTypes.has(a.targetType)) add({ id: requestFingerprint(['audit', a.id]), action: a.action, description: a.action.toLowerCase().replaceAll('_', ' '),
    entity: { type: a.targetType as DashboardActivity['entity']['type'], id: a.targetId }, occurredAt: a.createdAt, source: 'AUDIT_LOG', resourceType: null, quantity: null }, permitted(a.targetType, a.targetId));
  return result.toSorted((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || a.id.localeCompare(b.id));
}
