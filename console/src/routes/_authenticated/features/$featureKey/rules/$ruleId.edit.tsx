import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { RuleBuilder } from '@/components/rules/rule-builder';
import { ApiErrorState, ErrorState } from '@/components/shared/error-state';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { RequirePermission } from '@/components/shared/require-permission';
import { featureQueries } from '@/queries/feature-queries';

export const Route = createFileRoute('/_authenticated/features/$featureKey/rules/$ruleId/edit')({
  component: EditRulePage,
  pendingComponent: () => <LoadingSkeleton rows={6} />,
  errorComponent: ({ error }) => <ApiErrorState error={error} />,
});

function EditRulePage() {
  const { featureKey, ruleId } = Route.useParams();
  return (
    <RequirePermission permission="features.write">
      <EditRuleForm key={`${featureKey}:${ruleId}`} />
    </RequirePermission>
  );
}

function EditRuleForm() {
  const { featureKey, ruleId } = Route.useParams();
  const { t } = useTranslation('rules');
  const { data: feature } = useSuspenseQuery(featureQueries.detail(featureKey));
  const currentRule = feature.rules?.find((rule) => rule.id === ruleId);
  // A conflict refetch can remove the rule. Keep the draft mounted so it can be copied.
  const [openedRule] = useState(currentRule);
  const rule = openedRule ?? currentRule;

  if (!rule) {
    return <ErrorState message={t('errors.notFound', { ns: 'common' })} />;
  }

  return <RuleBuilder feature={feature} rule={rule} />;
}
