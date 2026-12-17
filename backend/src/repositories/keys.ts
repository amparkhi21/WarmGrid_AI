import { type Entities, type EntityType, idSchema } from '../models/entities';

export function partition(organizationId: string, type: EntityType) {
  return `ORG#${idSchema.parse(organizationId)}#TYPE#${type}`;
}
export function entityKey(organizationId: string, type: EntityType, id: string) {
  return { PK: partition(organizationId, type), SK: idSchema.parse(id) };
}
export function relation<K extends EntityType>(type: K, item: Entities[K]): string | undefined {
  if ('collectionCentreId' in item && (type === 'Inventory' || type === 'Donation')) return item.collectionCentreId;
  if ('shelterId' in item && type === 'Allocation') return item.shelterId;
  if ('volunteerId' in item && type === 'Delivery') return item.volunteerId ?? 'UNASSIGNED';
  if (type === 'Delivery') return 'UNASSIGNED';
  if ('risk' in item) return item.risk;
  if ('role' in item) return item.role;
  if ('targetId' in item) return `${item.targetType}#${item.targetId}`;
  return undefined;
}
export function toItem<K extends EntityType>(type: K, item: Entities[K]) {
  const pk = partition(item.organizationId, type);
  const related = relation(type, item);
  return {
    ...item, ...entityKey(item.organizationId, type, item.id), entityType: type,
    GSI1PK: `${pk}#STATUS#${item.status}`, GSI1SK: `${item.createdAt}#${item.id}`,
    ...(related ? { GSI2PK: `${pk}#REL#${related}`, GSI2SK: `${item.createdAt}#${item.id}` } : {}),
  };
}
export function fromItem(item: Record<string, unknown>) {
  const { PK, SK, GSI1PK, GSI1SK, GSI2PK, GSI2SK, entityType, ...entity } = item;
  return entity;
}
