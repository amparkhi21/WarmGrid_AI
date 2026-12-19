import { TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { createRepositories } from '../repositories';
import { toItem, entityKey } from '../repositories/keys';
import { userSchema, type User } from '../models/entities';
import { normalizeRole } from '../auth/roles';
import { DEMO_ORGANIZATION_ID } from './demo-data';

export function authDemoUsers(): User[] {
  const timestamp = '2026-12-01T00:00:00.000Z';
  return [
    { id: 'USR-MANAGER', name: 'Demo Shelter Manager', email: 'manager@warmgrid.example', role: 'SHELTER_MANAGER' },
    { id: 'USR-DONOR', name: 'Demo Donor', email: 'donor@warmgrid.example', role: 'DONOR' },
  ].map((item) => userSchema.parse({ ...item, organizationId: DEMO_ORGANIZATION_ID,
    status: 'ACTIVE', isDemo: true, version: 1, createdAt: timestamp, updatedAt: timestamp }));
}

// Additive companion to the unchanged, 63-record Phase 02 seed. Never changes
// an existing role, user status, inventory record or identity binding.
export async function seedAuthDemoUsers(client: DynamoDBDocumentClient, table: string) {
  const repos = createRepositories(client, table, DEMO_ORGANIZATION_ID);
  const organization = await repos.organizations.get(DEMO_ORGANIZATION_ID);
  const existingAdmin = await repos.users.get('USR-ADMIN'), existingVolunteer = await repos.users.get('USR-V1');
  if (!organization?.isDemo || organization.status !== 'ACTIVE' || !existingAdmin?.isDemo || !existingVolunteer?.isDemo) {
    throw new Error('Existing synthetic NGO and users are required; run db:seed first');
  }
  const additions = authDemoUsers();
  const missing: User[] = [];
  for (const user of additions) {
    const existing = await repos.users.get(user.id);
    if (!existing) missing.push(user);
    else if (!existing.isDemo || normalizeRole(existing.role) !== normalizeRole(user.role)) {
      throw new Error('Demo identity collision; existing records have been preserved');
    }
  }
  if (!missing.length) return { inserted: 0, existing: additions.length };
  try {
    await client.send(new TransactWriteCommand({ TransactItems: [
      ...missing.map((user) => ({ Put: { TableName: table, Item: toItem('User', user), ConditionExpression: 'attribute_not_exists(PK)' } })),
      { ConditionCheck: { TableName: table, Key: entityKey(DEMO_ORGANIZATION_ID, 'Organization', DEMO_ORGANIZATION_ID),
        ConditionExpression: 'isDemo = :demo AND #s = :active AND attribute_not_exists(deletedAt)',
        ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':demo': true, ':active': 'ACTIVE' },
      } },
    ] }));
    return { inserted: missing.length, existing: additions.length - missing.length };
  } catch (error) {
    if (error instanceof Error && error.name === 'TransactionCanceledException') {
      const present = await Promise.all(additions.map((user) => repos.users.get(user.id)));
      if (present.every((user, i) => user?.isDemo && normalizeRole(user.role) === normalizeRole(additions[i]!.role))) {
        return { inserted: 0, existing: additions.length };
      }
    }
    throw error;
  }
}
