import type { AuthContext } from '../auth/types';

declare global {
  namespace Express {
    interface Request { auth?: AuthContext }
    interface Locals {
      requestId: string;
    }
  }
}
