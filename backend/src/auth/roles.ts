import { z } from 'zod';

export const roleSchema = z.enum(['NGO_ADMIN', 'SHELTER_MANAGER', 'VOLUNTEER', 'DONOR']);
export type Role = z.infer<typeof roleSchema>;
export const storedRoleSchema = z.enum(['NGO Admin', 'Shelter Manager', 'Volunteer', 'Donor', ...roleSchema.options]);
export function normalizeRole(role: z.infer<typeof storedRoleSchema>): Role {
  const aliases = { 'NGO Admin': 'NGO_ADMIN', 'Shelter Manager': 'SHELTER_MANAGER', Volunteer: 'VOLUNTEER', Donor: 'DONOR' } as const;
  return roleSchema.parse(role in aliases ? aliases[role as keyof typeof aliases] : role);
}
const self = ['profile:read:self', 'permissions:read:self'] as const;
export const rolePermissions = {
  NGO_ADMIN: [...self, 'organization:manage', 'users:manage', 'shelters:manage', 'collection-centres:manage', 'inventory:manage',
    'allocations:manage', 'deliveries:manage', 'volunteers:read', 'donations:read', 'donations:create', 'donations:receive', 'donations:cancel', 'inventory:read', 'audit:read', 'emergencies:manage', 'citizen-reports:manage', 'pickups:manage'],
  SHELTER_MANAGER: [...self, 'shelters:read:assigned', 'shelters:update:assigned', 'requests:create:assigned', 'deliveries:read:assigned', 'allocations:read:assigned', 'emergencies:create:assigned', 'emergencies:read:assigned'],
  VOLUNTEER: [...self, 'deliveries:read:own', 'deliveries:read:available', 'deliveries:claim', 'deliveries:update:own', 'volunteers:read:self', 'volunteers:availability:self', 'citizen-reports:assigned', 'pickups:volunteer'],
  DONOR: [...self, 'donations:create', 'donations:read:own', 'donations:cancel:own', 'collection-centres:read:eligible', 'pickups:own'],
} as const satisfies Record<Role, readonly string[]>;
