import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { KeyRound, Plus, ShieldCheck, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import type { AuthProfile } from '@/api/types';
import type { TFunction } from 'i18next';

import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { EmptyState } from '@/components/shared/empty-state';
import { ApiErrorState } from '@/components/shared/error-state';
import { IntegrationCard } from '@/components/shared/integration-card';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { PageHeader } from '@/components/shared/page-header';
import { PermissionButton } from '@/components/shared/permission-button';
import { Badge } from '@/components/ui/badge';
import { useDeleteAuthProfile } from '@/mutations/auth-profile-mutations';
import { authProfileQueries } from '@/queries/auth-profile-queries';

export const Route = createFileRoute('/_authenticated/settings/auth-profiles/')({
  component: AuthProfilesPage,
  pendingComponent: () => <LoadingSkeleton rows={5} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function AuthProfilesPage() {
  const { t } = useTranslation('settings');
  const navigate = useNavigate();
  const { data: authProfiles } = useSuspenseQuery(authProfileQueries.list());
  const deleteAuthProfile = useDeleteAuthProfile();
  const [profileToDelete, setProfileToDelete] = useState<AuthProfile | null>(null);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('authProfiles.title')}
        description={t('authProfiles.subtitle')}
        actions={
          <PermissionButton
            permission="settings.manage"
            onClick={() => void navigate({ to: '/settings/auth-profiles/new' })}
          >
            <Plus className="mr-2 h-4 w-4" />
            {t('authProfiles.create')}
          </PermissionButton>
        }
      />

      {authProfiles.length === 0 ? (
        <EmptyState
          title={t('authProfiles.empty.title')}
          description={t('authProfiles.empty.description')}
        />
      ) : (
        <div className="grid gap-4">
          {authProfiles.map((profile) => (
            <IntegrationCard
              key={profile.key}
              itemKey={profile.key}
              name={profile.name}
              icon={getProfileIcon(profile)}
              badges={
                <Badge variant={profile.active ? 'success' : 'secondary'}>
                  {t(profile.active ? 'authProfiles.active' : 'authProfiles.inactive')}
                </Badge>
              }
              onEdit={() =>
                void navigate({ to: '/settings/auth-profiles/$key', params: { key: profile.key } })
              }
              onDelete={() => setProfileToDelete(profile)}
            >
              <ProfileDetails profile={profile} />
            </IntegrationCard>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={!!profileToDelete}
        onOpenChange={(open) => {
          if (!open) setProfileToDelete(null);
        }}
        title={t('authProfiles.deleteTitle')}
        description={t('authProfiles.deleteDescription', { key: profileToDelete?.key ?? '' })}
        variant="destructive"
        onConfirm={() => {
          if (!profileToDelete) return;
          deleteAuthProfile.mutate(profileToDelete.key, {
            onSuccess: () => {
              toast.success(t('authProfiles.deleteSuccess'));
              setProfileToDelete(null);
            },
            onError: () => toast.error(t('authProfiles.deleteError')),
          });
        }}
        loading={deleteAuthProfile.isPending}
      />
    </div>
  );
}

function getProfileIcon(profile: AuthProfile) {
  if (profile.type === 'api_key') {
    return KeyRound;
  }
  if (profile.type === 'oidc_standard') {
    return ShieldCheck;
  }
  return Sparkles;
}

function describeProfile(profile: AuthProfile, t: TFunction<'settings'>) {
  if (profile.type === 'api_key') {
    const location = profile.config.location === 'query' ? 'query' : 'header';
    return t('authProfiles.summary.apiKey', {
      location: t(`authProfiles.summary.location.${location}`),
      name: String(profile.config.name || t('authProfiles.summary.unnamed')),
    });
  }
  if (profile.type === 'oidc_standard') {
    return t('authProfiles.summary.oidc', {
      issuer: String(profile.config.issuer || t('authProfiles.summary.configuredIssuer')),
      audience: String(profile.config.audience || t('authProfiles.summary.configuredAudience')),
    });
  }
  return t('authProfiles.summary.customEndpoint', {
    url: String(profile.config.url || t('authProfiles.summary.configuredUrl')),
  });
}

function ProfileDetails({ profile }: { profile: AuthProfile }) {
  const { t } = useTranslation('settings');
  return (
    <>
      {' '}
      <p className="text-sm">{describeProfile(profile, t)}</p>
      <div className="text-muted-foreground flex flex-wrap gap-3 text-sm">
        <span>{t(`authProfiles.typeOptions.${profile.type}`)}</span>
        <span>
          {profile.cacheTTLSeconds
            ? t('authProfiles.cacheEnabledValue', { ttl: profile.cacheTTLSeconds })
            : t('authProfiles.cacheDisabledValue')}
        </span>
        <span>
          {t(profile.hasSecret ? 'authProfiles.secretConfigured' : 'authProfiles.secretMissing')}
        </span>
      </div>
    </>
  );
}
