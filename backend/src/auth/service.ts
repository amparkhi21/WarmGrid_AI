import type { Environment } from '../config/env';
import { createDynamoDBDocumentClient } from '../config/dynamodb';
import { IdentityRepository } from '../repositories/identity-repository';
import { AppError } from '../utils/app-error';
import { createCognitoTokenVerifier } from './cognito';
import { createDemoToken, createDemoTokenVerifier, DEMO_ISSUER } from './demo-token';
import { demoIdentities, demoIdentityIdSchema, type DemoIdentityId } from './demo-identities';
import { normalizeRole, rolePermissions } from './roles';
import type { AuthContext, AuthStore, TokenVerifier, VerifiedIdentity } from './types';

const unauthorized = () => new AppError(401, 'UNAUTHORIZED', 'Authentication required');
const forbidden = () => new AppError(403, 'FORBIDDEN', 'Access denied');
export function assertScopes(identity: { scopes: readonly string[] }, required: readonly string[]) {
  if (!required.every((scope) => identity.scopes.includes(scope))) throw forbidden();
}

export class AuthService {
  private storeInstance: AuthStore | undefined;
  private verifierInstance: TokenVerifier | undefined;
  constructor(private readonly config: Environment, dependencies: { store?: AuthStore; verifier?: TokenVerifier } = {}) {
    this.storeInstance = dependencies.store; this.verifierInstance = dependencies.verifier;
  }
  private get store() {
    return this.storeInstance ??= new IdentityRepository(createDynamoDBDocumentClient(this.config), this.config.DYNAMODB_TABLE_NAME);
  }
  private get verifier() {
    return this.verifierInstance ??= this.config.AUTH_MODE === 'cognito' ? createCognitoTokenVerifier(this.config)
      : createDemoTokenVerifier(this.config.DEMO_TOKEN_SIGNING_KEY!);
  }
  async authenticate(token: string): Promise<AuthContext> {
    if (this.config.AUTH_MODE === 'disabled') throw unauthorized();
    let identity: VerifiedIdentity;
    try {
      identity = await this.verifier.verify(token);
      if (identity.provider !== this.config.AUTH_MODE) throw new Error('Wrong provider');
    } catch { throw unauthorized(); }
    assertScopes(identity, this.config.AUTH_REQUIRED_SCOPES);
    if (identity.provider === 'demo') {
      if (identity.issuer !== DEMO_ISSUER) throw unauthorized();
      const selected = demoIdentityIdSchema.safeParse(identity.subject);
      if (!selected.success) throw unauthorized();
      const { organizationId, userId } = demoIdentities[selected.data];
      return this.loadContext(organizationId, userId, identity);
    }
    const binding = await this.store.getBinding(identity.issuer, identity.subject);
    if (!binding) throw forbidden();
    return this.loadContext(binding.organizationId, binding.userId, identity);
  }
  private async loadContext(organizationId: string, userId: string, identity: VerifiedIdentity): Promise<AuthContext> {
    const [user, organization] = await Promise.all([this.store.getUser(organizationId, userId), this.store.getOrganization(organizationId)]);
    if (!user || !organization || user.id !== userId || user.organizationId !== organizationId || organization.id !== organizationId
      || user.status !== 'ACTIVE' || user.deletedAt || organization.status !== 'ACTIVE' || organization.deletedAt
      || (identity.provider === 'demo' && (!user.isDemo || !organization.isDemo))) throw forbidden();
    const role = normalizeRole(user.role);
    return { userId: user.id, organizationId, role, permissions: rolePermissions[role], scopes: identity.scopes, provider: identity.provider,
      profile: { id: user.id, name: user.name, email: user.email, role, isDemo: user.isDemo,
        organization: { id: organization.id, name: organization.name } } };
  }
  async demoLogin(identityId: DemoIdentityId) {
    if (this.config.AUTH_MODE !== 'demo' || !this.config.LOCAL_DEMO_AUTH_ENABLED || this.config.NODE_ENV !== 'development') {
      throw new AppError(404, 'NOT_FOUND', 'Endpoint not found');
    }
    const { organizationId, userId } = demoIdentities[identityId];
    const context = await this.loadContext(organizationId, userId, { provider: 'demo', issuer: DEMO_ISSUER, subject: identityId, scopes: [] });
    return { accessToken: createDemoToken(identityId, this.config.DEMO_TOKEN_SIGNING_KEY!, this.config.DEMO_TOKEN_TTL_SECONDS),
      tokenType: 'Bearer', expiresIn: this.config.DEMO_TOKEN_TTL_SECONDS, profile: context.profile };
  }
}
