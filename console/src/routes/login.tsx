import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ArrowRight, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { returnPath } from '@/auth/return-path';
import { LanguageToggle } from '@/components/layout/language-toggle';
import { ThemeToggle } from '@/components/layout/theme-toggle';
import { FullScreenSpinner } from '@/components/shared/full-screen-spinner';
import { Button } from '@/components/ui/button';
import { env } from '@/config/env';
import { useAuth } from '@/hooks/use-auth';

export const Route = createFileRoute('/login')({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } =>
    search.redirect ? { redirect: returnPath(search.redirect) } : {},
  component: LoginPage,
});

function LoginPage() {
  const { t } = useTranslation('auth');
  const { isAuthenticated, isLoading, login } = useAuth();
  const { redirect } = Route.useSearch();
  const navigate = useNavigate();
  const [status, setStatus] = useState<'idle' | 'starting' | 'error'>('idle');
  const configured = !!env.oidcAuthority && !!env.oidcClientId;

  useEffect(() => {
    if (!isLoading && isAuthenticated) void navigate({ href: redirect ?? '/', replace: true });
  }, [isAuthenticated, isLoading, navigate, redirect]);

  if (isLoading || isAuthenticated) return <FullScreenSpinner />;

  const handleLogin = async () => {
    setStatus('starting');
    try {
      await login(redirect);
    } catch {
      setStatus('error');
    }
  };

  return (
    <main className="bg-surface-canvas flex min-h-dvh flex-col">
      <div className="flex justify-end gap-1 p-4">
        <LanguageToggle />
        <ThemeToggle />
      </div>
      <div className="flex flex-1 items-center justify-center px-4 pb-16">
        <section className="fe-panel-strong w-full max-w-sm p-6 sm:p-8">
          <div className="flex items-center gap-2 font-semibold tracking-tight">
            <img
              src={`${import.meta.env.BASE_URL}favicon.svg`}
              alt=""
              className="size-9 rounded-lg dark:bg-indigo-200"
            />
            {t('app.name', { ns: 'common' })}
          </div>
          <h1 className="mt-8 text-2xl font-bold tracking-tight">{t('login.title')}</h1>
          <p className="text-muted-foreground mt-2 text-sm">{t('login.subtitle')}</p>
          <Button
            className="mt-6 w-full"
            size="lg"
            onClick={handleLogin}
            disabled={!configured || status === 'starting'}
          >
            {status === 'starting' ? (
              <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
            ) : null}
            {status === 'starting' ? t('login.starting') : t('login.button')}
            {status === 'starting' ? null : <ArrowRight aria-hidden="true" />}
          </Button>
          {(!configured || status === 'error') && (
            <p className="text-destructive mt-4 text-sm" role="alert">
              {configured ? t('login.error') : t('login.notConfigured')}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}
