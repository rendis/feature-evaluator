import { Outlet, createFileRoute } from '@tanstack/react-router';

import { featureKeyParams } from '@/lib/resource-path';

export const Route = createFileRoute('/_authenticated/features/$featureKey')({
  params: featureKeyParams,
  component: () => <Outlet />,
});
