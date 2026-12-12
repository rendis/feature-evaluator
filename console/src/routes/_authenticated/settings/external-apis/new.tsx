import { createFileRoute } from '@tanstack/react-router';

import { ExternalApiBuilder } from '@/components/external-apis/external-api-builder';
import { RequirePermission } from '@/components/shared/require-permission';

export const Route = createFileRoute('/_authenticated/settings/external-apis/new')({
  component: ExternalApiCreatePage,
});

function ExternalApiCreatePage() {
  return (
    <RequirePermission permission="settings.manage">
      <ExternalApiBuilder key="new" />
    </RequirePermission>
  );
}
