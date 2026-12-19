import type { Allocation, Delivery, Donation, Shelter } from '../models/entities';

export function toFrontendShelter(item: Shelter) {
  const { id, name, area, people, needed, received, temp, risk, lat, lng } = item;
  return { id, name, area, people, needed, received, temp, risk, lat, lng };
}
export function toFrontendDelivery(item: Delivery, shelter: Shelter, volunteerName = 'Unassigned') {
  if (shelter.organizationId !== item.organizationId || shelter.id !== item.shelterId) throw new Error('Shelter relationship mismatch');
  const aliases = { PENDING: 'Pending', IN_TRANSIT: 'In transit', DELIVERED: 'Delivered' } as const;
  return { id: item.id, shelter: shelter.name, quantity: item.quantity,
    status: item.status in aliases ? aliases[item.status as keyof typeof aliases] : item.status, volunteer: volunteerName };
}

export function toFrontendAllocation(item: Allocation, shelter: Shelter) {
  if (item.organizationId !== shelter.organizationId || item.shelterId !== shelter.id) throw new Error('Shelter relationship mismatch');
  return { shelter: toFrontendShelter(shelter), quantity: item.quantity };
}
export function toFrontendDonation(item: Donation, centre: { id: string; organizationId: string; name: string }) {
  if (centre.organizationId !== item.organizationId || centre.id !== item.collectionCentreId) throw new Error('Centre relationship mismatch');
  return { id: item.id, donor: item.donor, quantity: item.quantity, centre: centre.name };
}
