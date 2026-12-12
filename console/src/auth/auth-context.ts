import { createContext } from 'react';

import type { Member } from '@/api/types';
import type { UserManager, User } from 'oidc-client-ts';

export interface AuthContextValue {
  isAuthenticated: boolean;
  isLoading: boolean;
  isMemberLoading: boolean;
  memberError: Error | null;
  retryMember: () => void;
  user: User | null;
  member: Member | null;
  login: (redirect?: string) => Promise<void>;
  logout: () => Promise<void>;
  userManager: UserManager | null;
}

const noop = async () => undefined;

export const AuthContext = createContext<AuthContextValue>({
  isAuthenticated: false,
  isLoading: true,
  isMemberLoading: false,
  memberError: null,
  retryMember: noop,
  user: null,
  member: null,
  login: noop,
  logout: noop,
  userManager: null,
});
