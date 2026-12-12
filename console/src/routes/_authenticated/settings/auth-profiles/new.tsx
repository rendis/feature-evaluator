import { createFileRoute } from '@tanstack/react-router';

import { AuthProfileBuilder } from '@/components/auth-profiles/auth-profile-builder';
import { RequirePermission } from '@/components/shared/require-permission';

export const Route = createFileRoute('/_authenticated/settings/auth-profiles/new')({
  component: AuthProfileCreatePage,
});

function AuthProfileCreatePage() {
  return (
    <RequirePermission permission="settings.manage">
      <AuthProfileBuilder key="new" />
    </RequirePermission>
  );
}
