import { Navigate, useRouter } from '@tanstack/react-router';
import { useState } from 'react';

import type { ReactNode } from 'react';

import { FullScreenSpinner } from '@/components/shared/full-screen-spinner';
import { useAuth } from '@/hooks/use-auth';

function LoginRedirect() {
  const router = useRouter();
  // Capture the protected page once. Navigation also updates the current location
  // before this guard unmounts.
  const [redirect] = useState(() => router.state.location.href);
  return <Navigate to="/login" search={{ redirect }} replace />;
}

export function AuthGuard({ children }: { children: ReactNode }) {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return <FullScreenSpinner />;
  }

  if (!isAuthenticated) {
    return <LoginRedirect />;
  }

  return <>{children}</>;
}
