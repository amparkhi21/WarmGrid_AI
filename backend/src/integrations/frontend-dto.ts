import type { Delivery, Donation, Shelter } from '../models/entities';

export function toFrontendShelter(item: Shelter) {
  const { id, name, area, people, needed, received, temp, risk, lat, lng } = item;
  return { id, name, area, people, needed, received, temp, risk, lat, lng };
}
export function toFrontendDelivery(item: Delivery, shelter: Shelter, volunteerName = 'Unassigned') {
  if (shelter.organizationId !== item.organizationId || shelter.id !== item.shelterId) throw new Error('Shelter relationship mismatch');
  return { id: item.id, shelter: shelter.name, quantity: item.quantity, status: item.status, volunteer: volunteerName };
}
export function toFrontendDonation(item: Donation, centre: { id: string; organizationId: string; name: string }) {
  if (centre.organizationId !== item.organizationId || centre.id !== item.collectionCentreId) throw new Error('Centre relationship mismatch');
  return { id: item.id, donor: item.donor, quantity: item.quantity, centre: centre.name };
}
