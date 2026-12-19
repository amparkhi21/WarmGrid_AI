import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { Environment } from '../config/env';
import { DEMO_ORGANIZATION_ID } from './demo-data';
import { createRepositories } from '../repositories';
import { ManagementRepository } from '../repositories/management-repository';
import { ManagementService } from '../services/management-service';
import { normalizeRole, rolePermissions } from '../auth/roles';
import type { AuthContext } from '../auth/types';

export async function seedDemoManagerAssignment(client: DynamoDBDocumentClient, config: Environment) {
  const repositories = createRepositories(client, config.DYNAMODB_TABLE_NAME, DEMO_ORGANIZATION_ID);
  const [org, admin, manager, shelter] = await Promise.all([repositories.organizations.get(DEMO_ORGANIZATION_ID), repositories.users.get('USR-ADMIN'),
    repositories.users.get('USR-MANAGER'), repositories.shelters.get('SH-105')]);
  if (!org?.isDemo || org.status !== 'ACTIVE' || !admin?.isDemo || admin.status !== 'ACTIVE' || normalizeRole(admin.role) !== 'NGO_ADMIN'
    || !manager?.isDemo || manager.status !== 'ACTIVE' || normalizeRole(manager.role) !== 'SHELTER_MANAGER' || !shelter?.isDemo || shelter.status !== 'ACTIVE') {
    throw new Error('Active synthetic admin, manager, NGO and SH-105 are required; run db:seed and auth:seed first');
  }
  if (shelter.assignedManagerId === manager.id) return { assigned: false, shelterId: shelter.id, managerId: manager.id, version: shelter.version };
  if (shelter.assignedManagerId) throw new Error('Existing shelter assignment preserved; review it explicitly');
  const actor: AuthContext = { userId: admin.id, organizationId: org.id, role: 'NGO_ADMIN', permissions: rolePermissions.NGO_ADMIN,
    scopes: [], provider: 'demo', profile: { id: admin.id, name: admin.name, email: admin.email, role: 'NGO_ADMIN', isDemo: true, organization: { id: org.id, name: org.name } } };
  const service = new ManagementService(config, (organizationId) => new ManagementRepository(client, config.DYNAMODB_TABLE_NAME, organizationId));
  const result = await service.patchShelter(actor, shelter.id, { version: shelter.version, assignedManagerId: manager.id });
  return { assigned: true, shelterId: result.id, managerId: manager.id, version: result.version };
}
