import { createFileRoute } from '@tanstack/react-router';

import { FeatureBuilder } from '@/components/features/feature-builder';
import { RequirePermission } from '@/components/shared/require-permission';

export const Route = createFileRoute('/_authenticated/features/new')({
  component: NewFeaturePage,
});

function NewFeaturePage() {
  return (
    <RequirePermission permission="features.write">
      <FeatureBuilder />
    </RequirePermission>
  );
}
