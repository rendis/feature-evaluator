import { useQuery } from '@tanstack/react-query';
import { UserManager, type User } from 'oidc-client-ts';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import type { Member } from '@/api/types';

import { setTokenProvider } from '@/api/client';
import { AuthContext } from '@/auth/auth-context';
import { ErrorState } from '@/components/shared/error-state';
import { env } from '@/config/env';
import { oidcConfig } from '@/config/oidc';
import { queryClient } from '@/config/query-client';
import { memberQueries } from '@/queries/member-queries';
import { workspaceQueries } from '@/queries/workspace-queries';
import { useWorkspaceStore } from '@/stores/workspace-store';

const mockMember: Member = {
  id: 'dev-user',
  email: 'dev@local.dev',
  role: 'owner',
  displayName: 'Dev User',
  addedBy: 'system',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

function useOidcSession() {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(!env.authDisabled);
  const [userManager] = useState(() => {
    if (env.authDisabled) return null;
    try {
      return new UserManager(oidcConfig);
    } catch {
      // Accessing Web Storage can throw before interactive login even starts.
      return null;
    }
  });

  useEffect(() => {
    if (!userManager) {
      if (!env.authDisabled) return;
      setTokenProvider(() => 'dev-token');
      return () => setTokenProvider(null);
    }

    let active = true;
    const clear = () => {
      setTokenProvider(null);
      setUser(null);
      queryClient.clear();
    };
    const expire = () => {
      clear();
      void userManager.removeUser().catch(() => {
        // Local access is already cleared even when browser storage is unavailable.
      });
    };
    const load = (next: User) => {
      setTokenProvider(() => (next.expired ? null : next.access_token), expire);
      setUser(next);
    };
    const events = userManager.events;
    const unsubscribe = [
      events.addUserLoaded(load),
      events.addUserUnloaded(clear),
      events.addAccessTokenExpired(expire),
      events.addUserSignedOut(expire),
    ];

    void userManager
      .getUser()
      .then(async (stored) => {
        if (!active || !stored) return;
        if (!stored.expired) load(stored);
        else if (stored.refresh_token) await userManager.signinSilent();
      })
      .catch(() => {
        // An unreadable or expired session returns to interactive sign-in.
      })
      .finally(() => {
        if (active) {
          userManager.startSilentRenew();
          setIsLoading(false);
        }
      });

    return () => {
      active = false;
      for (const remove of unsubscribe) remove();
      userManager.stopSilentRenew();
      setTokenProvider(null);
    };
  }, [userManager]);

  return { isLoading, user, userManager };
}

function useWorkspaceMember(isAuthenticated: boolean, workspaceKey: string) {
  const { data: access } = useQuery({ ...workspaceQueries.access(), enabled: isAuthenticated });
  const current = access?.data.find(
    (workspace) => workspace.key === workspaceKey && !workspace.archivedAt,
  );
  const membership = useQuery({
    ...memberQueries.me(workspaceKey),
    enabled: isAuthenticated && !!current && !env.authDisabled,
  });
  const role = current?.membershipRole;
  const devMember = useMemo(() => (role ? { ...mockMember, role } : null), [role]);
  const { refetch } = membership;
  const retryMember = useCallback(() => void refetch(), [refetch]);
  return {
    member: env.authDisabled ? devMember : current ? (membership.data ?? null) : null,
    isMemberLoading: membership.isLoading,
    memberError: membership.error,
    retryMember,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const workspaceKey = useWorkspaceStore((state) => state.workspaceKey);
  const { isLoading, user, userManager } = useOidcSession();
  const isAuthenticated = env.authDisabled || (!!user && !user.expired);
  const { isMemberLoading, member, memberError, retryMember } = useWorkspaceMember(
    isAuthenticated,
    workspaceKey,
  );

  const login = useCallback(
    async (redirect?: string) => {
      await userManager?.signinRedirect({ state: { redirect } });
    },
    [userManager],
  );

  const { t } = useTranslation('auth');
  const logout = useCallback(async () => {
    if (!userManager) return;
    try {
      await userManager.signoutRedirect();
    } catch {
      // Still sign out locally when the provider is unavailable.
      await userManager.removeUser().catch(() => {
        setTokenProvider(null);
        queryClient.clear();
      });
      toast.error(t('login.logoutError'));
    }
  }, [userManager, t]);

  const value = useMemo(
    () => ({
      isAuthenticated,
      isLoading,
      isMemberLoading,
      memberError,
      retryMember,
      user,
      member,
      login,
      logout,
      userManager,
    }),
    [
      isAuthenticated,
      user,
      member,
      isLoading,
      isMemberLoading,
      memberError,
      retryMember,
      login,
      logout,
      userManager,
    ],
  );

  if (!env.authDisabled && !userManager) {
    return (
      <main className="mx-auto max-w-xl p-6">
        <ErrorState message={t('login.startupError')} onRetry={() => window.location.reload()} />
      </main>
    );
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
