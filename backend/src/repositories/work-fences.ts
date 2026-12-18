import type { TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import type { Allocation, Delivery } from '../models/entities';
import { entityKey } from './keys';

export type WorkRecord = Allocation | Delivery;
export type FacilityType = 'Shelter' | 'CollectionCentre';
export const workFenceKey = (org: string, type: FacilityType, id: string) => ({ PK: `ORG#${org}#TYPE#ManagementFence`, SK: `${type}#${id}` });
export function isActiveWork(item: WorkRecord) {
  return !item.deletedAt && ['APPROVED', 'RESERVED', 'IN_TRANSIT', 'Pending', 'In transit', 'PENDING', 'CLAIMED', 'PICKED_UP', 'FAILED'].includes(item.status);
}
type Operation = NonNullable<TransactWriteCommandInput['TransactItems']>[number];
// All existing work writers participate. A deactivation reads the fence BEFORE
// reading work, then condition-checks that revision together with the status write.
export function workFenceOperations(table: string, org: string, after: WorkRecord, before?: WorkRecord,
  existingChecks: FacilityType[] = [], expectedShelterRevision?: number): Operation[] {
  const refs = new Map<string, { type: FacilityType; id: string; needsActive: boolean }>();
  for (const item of [before, after]) {
    if (!item) continue;
    for (const [type, id] of [['Shelter', item.shelterId], ['CollectionCentre', item.collectionCentreId]] as const) {
      const key = `${type}#${id}`;
      refs.set(key, { type, id, needsActive: Boolean(refs.get(key)?.needsActive || (item === after && isActiveWork(after))) });
    }
  }
  return [...refs.values()].flatMap(({ type, id, needsActive }): Operation[] => [
    { Update: { TableName: table, Key: workFenceKey(org, type, id), UpdateExpression: 'ADD revision :one',
      ...(type === 'Shelter' && expectedShelterRevision !== undefined ? {
        ConditionExpression: expectedShelterRevision === 0 ? 'attribute_not_exists(PK)' : 'revision = :revision',
      } : {}),
      ExpressionAttributeValues: { ':one': 1, ...(type === 'Shelter' && expectedShelterRevision ? { ':revision': expectedShelterRevision } : {}) },
    } },
    ...(needsActive && !existingChecks.includes(type) ? [{ ConditionCheck: {
      TableName: table, Key: entityKey(org, type, id),
      // Missing references remain permitted only by legacy low-level CRUD. An
      // existing inactive/archived facility can never receive active work.
      ConditionExpression: 'attribute_not_exists(PK) OR (#s = :active AND attribute_not_exists(deletedAt))',
      ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':active': 'ACTIVE' },
    } }] : []),
  ]);
}
