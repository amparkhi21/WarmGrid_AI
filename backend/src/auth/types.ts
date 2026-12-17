import type { Organization, User } from '../models/entities';
import type { Role } from './roles';

export interface VerifiedIdentity { provider: 'cognito' | 'demo'; issuer: string; subject: string; scopes: string[] }
export interface TokenVerifier { verify(token: string): Promise<VerifiedIdentity> }
export interface IdentityBinding {
  issuer: string; subject: string; organizationId: string; userId: string;
}
export interface AuthStore {
  getBinding(issuer: string, subject: string): Promise<IdentityBinding | undefined>;
  getUser(organizationId: string, userId: string): Promise<User | undefined>;
  getOrganization(organizationId: string): Promise<Organization | undefined>;
}
export interface AuthContext {
  userId: string; organizationId: string; role: Role; permissions: readonly string[];
  scopes: readonly string[]; provider: VerifiedIdentity['provider'];
  profile: { id: string; name: string; email: string; role: Role; isDemo: boolean;
    organization: { id: string; name: string } };
}
