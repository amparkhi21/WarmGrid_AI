import { resourceTypeSchema, type Allocation, type Delivery, type Inventory, type ResourceType, type Shelter } from '../models/entities';
import { AppError } from '../utils/app-error';

export function safeQuantitySum(values: number[]) {
  return values.reduce((sum, quantity) => {
    const next = sum + quantity;
    if (!Number.isSafeInteger(next)) throw new AppError(409, 'QUANTITY_OVERFLOW', 'Resource totals exceed the supported range');
    return next;
  }, 0);
}
export function shelterRequirements(shelter: Shelter) {
  return resourceTypeSchema.options.map((resourceType) => {
    const recorded = shelter.requirements?.find((r) => r.resourceType === resourceType);
    return { resourceType, requiredQuantity: recorded?.requiredQuantity ?? (resourceType === 'BLANKET' ? shelter.needed : 0),
      availableQuantity: recorded?.availableQuantity ?? (resourceType === 'BLANKET' ? shelter.received : 0) };
  });
}
// Only these quantities are known. The six-row arithmetic view above is retained
// for legacy consumers; it must never be persisted or used as an AI input.
export function recordedRequirements(shelter: Shelter) {
  return shelterRequirements(shelter).filter(r => r.resourceType === 'BLANKET'
    || shelter.requirements?.some(known => known.resourceType === r.resourceType));
}
export function calculateShortages(shelter: Shelter, allocations: Allocation[], deliveries: Delivery[]) {
  return shelterRequirements(shelter).map((requirement) => {
    const incoming = new Map<string, number>();
    for (const allocation of allocations) {
      if (allocation.organizationId !== shelter.organizationId || allocation.shelterId !== shelter.id || allocation.deletedAt
        || allocation.resourceType !== requirement.resourceType || !['APPROVED', 'RESERVED', 'IN_TRANSIT'].includes(allocation.status)) continue;
      const linked = deliveries.filter((d) => !d.deletedAt && d.organizationId === shelter.organizationId && d.allocationId === allocation.id);
      // Allocation is the quantity source. Delivery rows corroborate progress,
      // never add a second incoming quantity for the same allocation.
      if ((allocation.deliveryId && !linked.some(d => d.id === allocation.deliveryId))
        || linked.some((d) => ['Delivered', 'DELIVERED', 'CANCELLED', 'RETURNED'].includes(d.status)
        || ['DELIVERED', 'RETURNED'].includes(d.custodyStatus ?? '') || (allocation.deliveryId && allocation.deliveryId !== d.id) || d.shelterId !== allocation.shelterId
        || d.collectionCentreId !== allocation.collectionCentreId || d.resourceType !== allocation.resourceType || d.quantity !== allocation.quantity)) continue;
      incoming.set(allocation.id, allocation.quantity);
    }
    const confirmedIncomingQuantity = safeQuantitySum([...incoming.values()]);
    const physicalShortage = Math.max(0, requirement.requiredQuantity - requirement.availableQuantity);
    return { ...requirement, confirmedIncomingQuantity, physicalShortage,
      netUnmetDemand: Math.max(0, physicalShortage - confirmedIncomingQuantity) };
  });
}
export function inventorySummary(organizationId: string, centreId: string, inventory: Inventory[]) {
  const resources = resourceTypeSchema.options.map((resourceType: ResourceType) => {
    const record = inventory.find((r) => !r.deletedAt && r.organizationId === organizationId && r.collectionCentreId === centreId && r.resourceType === resourceType);
    return { resourceType, availableQuantity: record?.availableQuantity ?? 0, reservedQuantity: record?.reservedQuantity ?? 0,
      inTransitQuantity: record?.inTransitQuantity ?? 0, receivedQuantity: record?.receivedQuantity ?? 0,
      distributedQuantity: record?.distributedQuantity ?? 0, version: record?.version ?? null };
  });
  const sum = (key: 'availableQuantity' | 'reservedQuantity' | 'inTransitQuantity' | 'receivedQuantity' | 'distributedQuantity') => safeQuantitySum(resources.map((r) => r[key]));
  return { collectionCentreId: centreId, resources, totals: { availableQuantity: sum('availableQuantity'), reservedQuantity: sum('reservedQuantity'),
    inTransitQuantity: sum('inTransitQuantity'), receivedQuantity: sum('receivedQuantity'), distributedQuantity: sum('distributedQuantity') } };
}
