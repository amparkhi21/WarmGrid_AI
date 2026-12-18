import type { Allocation, CollectionCentre, Delivery, Shelter } from '../models/entities';
import { allocationReviews } from './allocation-calculations';
export function deliveryStatus(d: Delivery): string {
  if (d.status === 'Pending') return d.volunteerId ? 'CLAIMED' : 'PENDING';
  return ({ 'In transit': 'IN_TRANSIT', Delivered: 'DELIVERED' } as Record<string, string>)[d.status] ?? d.status;
}
export const terminalDelivery = (d: Delivery) => ['DELIVERED', 'CANCELLED', 'RETURNED'].includes(deliveryStatus(d));
export const hasCustody = (d: Delivery) => ['PICKED_UP', 'IN_TRANSIT', 'FAILED'].includes(deliveryStatus(d));
export function deliveryReview(d: Delivery, a: Allocation, shelter: Shelter, centre: CollectionCentre, allocations: Allocation[], deliveries: Delivery[]) {
  const review = allocationReviews(shelter, [...allocations.filter((r) => r.id !== a.id), a], [...deliveries.filter((r) => r.id !== d.id), d]).get(a.id)!;
  const reasons = [...review.reasons];
  if (!terminalDelivery(d) && centre.status !== 'ACTIVE') reasons.push('INACTIVE_CENTRE');
  if (deliveryStatus(d) === 'FAILED') reasons.push('DELIVERY_FAILED');
  return { ...review, reasons, reviewRequired: reasons.length > 0,
    explanation: reasons.length ? `${review.explanation} Delivery review: ${reasons.join(', ')}.` : review.explanation };
}
