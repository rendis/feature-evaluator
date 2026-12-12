import { Link, Navigate, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { User } from 'oidc-client-ts';

import { callbackDestination } from '@/auth/return-path';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';

export function CallbackHandler() {
  const { t } = useTranslation('auth');
  const { userManager } = useAuth();
  const navigate = useNavigate();
  const [hasError, setHasError] = useState(false);
  const result = useRef<Promise<User> | null>(null);

  useEffect(() => {
    if (!userManager) return;
    let active = true;
    // The code can only be exchanged once, even when StrictMode re-runs the effect.
    result.current ??= userManager.signinRedirectCallback();
    void result.current
      .then((user) => {
        if (active) return navigate({ href: callbackDestination(user.state), replace: true });
      })
      .catch(() => {
        if (active) setHasError(true);
      });
    return () => {
      active = false;
    };
  }, [userManager, navigate]);

  if (!userManager) return <Navigate to="/" replace />;

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
      {hasError ? (
        <>
          <h1 role="alert" className="text-2xl font-bold">
            {t('callback.error')}
          </h1>
          <Button asChild>
            <Link to="/login" replace>
              {t('callback.retry')}
            </Link>
          </Button>
        </>
      ) : (
        <>
          <div className="border-primary size-8 rounded-full border-4 border-t-transparent motion-safe:animate-spin" />
          <p role="status" className="text-muted-foreground">
            {t('callback.processing')}
          </p>
        </>
      )}
    </main>
  );
}
