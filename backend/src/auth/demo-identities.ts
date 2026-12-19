import { z } from 'zod';
import { DEMO_ORGANIZATION_ID } from '../database/demo-data';

// Selection aliases, not user-supplied roles or organization IDs.
export const demoIdentities = {
  'ngo-admin': { userId: 'USR-ADMIN', organizationId: DEMO_ORGANIZATION_ID },
  'shelter-manager': { userId: 'USR-MANAGER', organizationId: DEMO_ORGANIZATION_ID },
  volunteer: { userId: 'USR-V1', organizationId: DEMO_ORGANIZATION_ID },
  donor: { userId: 'USR-DONOR', organizationId: DEMO_ORGANIZATION_ID },
} as const;
export const demoIdentityIdSchema = z.enum(['ngo-admin', 'shelter-manager', 'volunteer', 'donor']);
export type DemoIdentityId = z.infer<typeof demoIdentityIdSchema>;
