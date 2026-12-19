import type { Allocation, Delivery, ResourceType, Shelter } from '../models/entities';
import { calculateShortages } from './management-calculations';

export const requirementRevision = (shelter: Shelter) => shelter.requirementVersion ?? shelter.version;
export const isCommitted = (a: Allocation) => !a.deletedAt && ['APPROVED', 'RESERVED', 'IN_TRANSIT'].includes(a.status);
export function linkedDeliveries(a: Allocation, deliveries: Delivery[]) {
  return deliveries.filter((d) => !d.deletedAt && d.organizationId === a.organizationId && d.allocationId === a.id);
}
export function matchingDelivery(a: Allocation, d: Delivery) {
  return a.organizationId === d.organizationId && a.id === d.allocationId && a.shelterId === d.shelterId
    && (!a.deliveryId || a.deliveryId === d.id)
    && a.collectionCentreId === d.collectionCentreId && a.resourceType === d.resourceType && a.quantity === d.quantity;
}
export function releaseEligible(a: Allocation, deliveries: Delivery[]) {
  const linked = linkedDeliveries(a, deliveries), d = linked[0];
  return ['APPROVED', 'RESERVED'].includes(a.status) && linked.length === 1 && !!d
    && matchingDelivery(a, d) && ['PENDING', 'Pending'].includes(d.status) && !d.volunteerId;
}
export function commitmentIntegrity(shelter: Shelter, allocations: Allocation[], deliveries: Delivery[], resource: ResourceType) {
  const committed = allocations.filter((a) => a.organizationId === shelter.organizationId && a.shelterId === shelter.id && a.resourceType === resource && isCommitted(a));
  const broken = committed.some((a) => {
    const linked = linkedDeliveries(a, deliveries);
    return Boolean(a.deliveryId && !linked.some(d => d.id === a.deliveryId)) || linked.length > 1 || linked.some((d) => !matchingDelivery(a, d)
      || ['DELIVERED', 'RETURNED'].includes(d.custodyStatus ?? '') || ['CANCELLED', 'DELIVERED', 'Delivered', 'RETURNED'].includes(d.status));
  });
  const orphan = deliveries.some((d) => !d.deletedAt && d.organizationId === shelter.organizationId && d.shelterId === shelter.id
    && d.resourceType === resource && ['PENDING', 'Pending', 'CLAIMED', 'PICKED_UP', 'IN_TRANSIT', 'In transit', 'FAILED'].includes(d.status)
    && !allocations.some((a) => !a.deletedAt && a.organizationId === shelter.organizationId && a.id === d.allocationId && isCommitted(a)));
  return !broken && !orphan;
}
export interface AllocationReview {
  reviewRequired: boolean; requirementChanged: boolean; currentRequirementVersion: number;
  reasons: string[]; explanation: string; excessCommitmentQuantity: number;
  suggestedReleaseQuantity: number; suggestedReassignmentQuantity: number; requiresNgoApproval: boolean;
}
// Allocate one combined excess deterministically; never recommend releasing it twice.
export function allocationReviews(shelter: Shelter, allocations: Allocation[], deliveries: Delivery[]) {
  const result = new Map<string, AllocationReview>(), revision = requirementRevision(shelter);
  const local = allocations.filter((a) => !a.deletedAt && a.organizationId === shelter.organizationId && a.shelterId === shelter.id);
  for (const shortage of calculateShortages(shelter, local, deliveries)) {
    const related = local.filter((a) => a.resourceType === shortage.resourceType);
    const integrity = commitmentIntegrity(shelter, local, deliveries, shortage.resourceType);
    const excess = Math.max(0, shortage.confirmedIncomingQuantity - shortage.physicalShortage);
    let remaining = excess;
    const suggestions = new Map<string, { release: number; reassign: number }>();
    const candidates = related.filter(isCommitted).sort((a, b) =>
      Number(releaseEligible(b, deliveries)) - Number(releaseEligible(a, deliveries))
      || (a.priorityScore ?? 0) - (b.priorityScore ?? 0) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    for (const a of candidates) {
      const suggested = Math.min(remaining, a.quantity); remaining -= suggested;
      suggestions.set(a.id, releaseEligible(a, deliveries) ? { release: suggested, reassign: 0 } : { release: 0, reassign: suggested });
    }
    for (const a of related) {
      const active = a.status === 'PROPOSED' || isCommitted(a);
      const changed = active && a.requirementVersion !== undefined && a.requirementVersion !== revision;
      const reasons: string[] = [];
      if (active && shelter.status !== 'ACTIVE') reasons.push('INACTIVE_SHELTER');
      if (changed) reasons.push('REQUIREMENT_CHANGED');
      if (active && !integrity) reasons.push('COMMITMENT_INCONSISTENT');
      if (isCommitted(a) && excess > 0) reasons.push('EXCESS_COMMITMENT');
      if (a.status === 'PROPOSED' && a.quantity > shortage.netUnmetDemand) reasons.push('INSUFFICIENT_DEMAND');
      const suggested = suggestions.get(a.id);
      result.set(a.id, { reviewRequired: reasons.length > 0, requirementChanged: changed, currentRequirementVersion: revision,
        reasons, explanation: reasons.length ? `Review required: ${reasons.join(', ')}. Requirement revision ${a.requirementVersion ?? 'unknown'}; current revision ${revision}. Physical shortage ${shortage.physicalShortage}; confirmed incoming ${shortage.confirmedIncomingQuantity}; combined excess ${excess}.`
          : 'Allocation is consistent with the current requirement and confirmed incoming commitments.',
        excessCommitmentQuantity: isCommitted(a) ? excess : 0, suggestedReleaseQuantity: suggested?.release ?? 0,
        suggestedReassignmentQuantity: suggested?.reassign ?? 0, requiresNgoApproval: reasons.length > 0 });
    }
  }
  return result;
}
