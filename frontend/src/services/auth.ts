import type { ApiClient } from '../api/client';
import type { AuthContext, DemoIdentityId, DemoLogin } from '../types/contracts';
import type { ReadOptions } from './shared';
/** Phase 11.2 will provide the identity UI and in-memory token lifecycle. */
export function createAuthService(client: ApiClient) {
  return {
    me: (options?: ReadOptions) => client.get<AuthContext['profile']>('/auth/me', options),
    permissions: (options?: ReadOptions) => client.get<Pick<AuthContext, 'role' | 'permissions'>>('/auth/permissions', options),
    demoLogin: (identityId: DemoIdentityId, options?: ReadOptions) => client.post<DemoLogin>('/auth/demo-login', { identityId }, options),
  };
}
