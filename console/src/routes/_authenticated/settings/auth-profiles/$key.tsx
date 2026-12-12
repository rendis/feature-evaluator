import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';

import { AuthProfileBuilder } from '@/components/auth-profiles/auth-profile-builder';
import { ApiErrorState } from '@/components/shared/error-state';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { RequirePermission } from '@/components/shared/require-permission';
import { integrationKeyParams } from '@/lib/resource-path';
import { authProfileQueries } from '@/queries/auth-profile-queries';

export const Route = createFileRoute('/_authenticated/settings/auth-profiles/$key')({
  params: integrationKeyParams,
  component: AuthProfileDetailPage,
  pendingComponent: () => <LoadingSkeleton rows={8} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function AuthProfileDetailPage() {
  return (
    <RequirePermission permission="settings.manage">
      <AuthProfileEditForm />
    </RequirePermission>
  );
}

function AuthProfileEditForm() {
  const { key } = Route.useParams();
  const { data: profile } = useSuspenseQuery(authProfileQueries.detail(key));

  return <AuthProfileBuilder key={profile.key} profile={profile} />;
}
