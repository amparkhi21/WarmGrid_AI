import { type Entities, type EntityType, inventoryId, resourceTypeSchema } from '../models/entities';

export const DEMO_ORGANIZATION_ID = 'NGO-DEMO-001';
const timestamp = '2026-12-01T00:00:00.000Z';
const common = (id: string) => ({ id, organizationId: DEMO_ORGANIZATION_ID,
  createdAt: timestamp, updatedAt: timestamp, version: 1, isDemo: true });
export type DemoRecord = { [K in EntityType]: { type: K; entity: Entities[K] } }[EntityType];

export function buildDemoData(): DemoRecord[] {
  const organizations: Entities['Organization'][] = [{ ...common(DEMO_ORGANIZATION_ID), name: 'Fictional Aurora Winter Relief NGO', status: 'ACTIVE' }];
  const users: Entities['User'][] = [{ ...common('USR-ADMIN'), name: 'Demo Administrator', email: 'admin@warmgrid.example', role: 'NGO Admin', status: 'ACTIVE' },
    ...Array.from({ length: 8 }, (_, i): Entities['User'] => ({ ...common(`USR-V${i + 1}`),
      name: `Demo Volunteer ${i + 1}`, email: `volunteer${i + 1}@warmgrid.example`, role: 'Volunteer', status: 'ACTIVE' })),
  ];
  const shelters: Entities['Shelter'][] = [
    { ...common('SH-101'), name: 'Demo North River Shelter', area: 'North Delhi', people: 180, needed: 180, received: 0, temp: 1, risk: 'Critical', lat: 28.674, lng: 77.244, status: 'ACTIVE' },
    { ...common('SH-102'), name: 'Demo Old Gate Shelter', area: 'Central Delhi', people: 145, needed: 145, received: 0, temp: 3, risk: 'High', lat: 28.668, lng: 77.229, status: 'ACTIVE' },
    { ...common('SH-103'), name: 'Demo Garden Shelter', area: 'East Delhi', people: 120, needed: 120, received: 40, temp: 6, risk: 'Moderate', lat: 28.656, lng: 77.231, status: 'ACTIVE' },
    { ...common('SH-104'), name: 'Demo South Haven', area: 'South Delhi', people: 95, needed: 95, received: 30, temp: 4, risk: 'High', lat: 28.529, lng: 77.287, status: 'ACTIVE' },
    { ...common('SH-105'), name: 'Demo West Warming Centre', area: 'West Delhi', people: 40, needed: 0, received: 0, temp: 10, risk: 'Low', lat: 28.591, lng: 77.046, status: 'ACTIVE' },
  ];
  const centres: Entities['CollectionCentre'][] = Array.from({ length: 3 }, (_, i) => ({ ...common(`CC-${i + 1}`),
    name: `Demo Collection Centre ${i + 1}`, area: ['North Delhi', 'Central Delhi', 'South Delhi'][i]!, lat: 28.6 + i * 0.01, lng: 77.2 + i * 0.01, status: 'ACTIVE' }));
  const volunteers: Entities['Volunteer'][] = Array.from({ length: 8 }, (_, i) => ({ ...common(`VOL-${i + 1}`),
    name: `Demo Volunteer ${i + 1}`, userId: `USR-V${i + 1}`, status: i === 0 ? 'BUSY' : 'AVAILABLE' }));
  const donationDetails = [
    ['CC-1', 'BLANKET', 300], ['CC-1', 'BLANKET', 200], ['CC-2', 'BLANKET', 200], ['CC-3', 'BLANKET', 120],
    ['CC-1', 'JACKET', 60], ['CC-2', 'SWEATER', 80], ['CC-3', 'GLOVES', 100], ['CC-1', 'SOCKS', 120],
    ['CC-2', 'OTHER', 40], ['CC-3', 'JACKET', 50],
  ] as const;
  const donations: Entities['Donation'][] = donationDetails.map(([collectionCentreId, resourceType, quantity], i) => ({
    ...common(`DN-${i + 1}`), donor: `Fictional Demo Donor ${i + 1}`, collectionCentreId, resourceType, quantity, status: 'RECEIVED',
  }));
  const allocationDetails = [
    ['CC-1', 'SH-101', 80, 'RESERVED'], ['CC-2', 'SH-102', 60, 'IN_TRANSIT'],
    ['CC-3', 'SH-103', 40, 'DELIVERED'], ['CC-1', 'SH-104', 30, 'DELIVERED'],
  ] as const;
  const allocations: Entities['Allocation'][] = allocationDetails.map(([collectionCentreId, shelterId, quantity, status], i) => ({
    ...common(`AL-${i + 1}`), collectionCentreId, shelterId, quantity, status,
    inventoryId: inventoryId(collectionCentreId, 'BLANKET'), resourceType: 'BLANKET',
  }));
  const inventory: Entities['Inventory'][] = centres.flatMap((centre) => resourceTypeSchema.options.map((resourceType) => {
    const relevant = allocations.filter((a) => a.collectionCentreId === centre.id && a.resourceType === resourceType);
    const receivedQuantity = donations.filter((d) => d.collectionCentreId === centre.id && d.resourceType === resourceType).reduce((sum, d) => sum + d.quantity, 0);
    const sum = (status: Entities['Allocation']['status']) => relevant.filter((a) => a.status === status).reduce((total, a) => total + a.quantity, 0);
    const reservedQuantity = sum('RESERVED'), inTransitQuantity = sum('IN_TRANSIT'), distributedQuantity = sum('DELIVERED');
    return { ...common(inventoryId(centre.id, resourceType)), collectionCentreId: centre.id, resourceType, status: 'ACTIVE',
      receivedQuantity, reservedQuantity, inTransitQuantity, distributedQuantity,
      availableQuantity: receivedQuantity - reservedQuantity - inTransitQuantity - distributedQuantity };
  }));
  const deliveries: Entities['Delivery'][] = allocations.map((a, i) => ({ ...common(`DL-${i + 1}`),
    allocationId: a.id, shelterId: a.shelterId, collectionCentreId: a.collectionCentreId, resourceType: a.resourceType,
    quantity: a.quantity, status: a.status === 'RESERVED' ? 'Pending' : a.status === 'IN_TRANSIT' ? 'In transit' : 'Delivered',
    ...(i ? { volunteerId: `VOL-${i}` } : {}),
  }));
  const auditLogs: Entities['AuditLog'][] = [{ ...common('AUDIT-DEMO-001'), actorUserId: 'USR-ADMIN',
    action: 'SYNTHETIC_DATASET_CREATED', targetType: 'Organization', targetId: DEMO_ORGANIZATION_ID, status: 'RECORDED' }];
  const records: DemoRecord[] = [];
  const add = <K extends EntityType>(type: K, entities: Entities[K][]) => {
    for (const entity of entities) records.push({ type, entity } as DemoRecord);
  };
  add('Organization', organizations); add('User', users); add('Shelter', shelters); add('CollectionCentre', centres);
  add('Volunteer', volunteers); add('Donation', donations); add('Inventory', inventory);
  add('Allocation', allocations); add('Delivery', deliveries); add('AuditLog', auditLogs);
  return records;
}
