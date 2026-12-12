import { api } from './client';

import type {
  ExternalApiBinding,
  FeatureExpressionSchema,
  FeatureExpressionScenario,
  FeatureExpressionTestResponse,
  ExpressionValidateResponse,
  SourceBindings,
} from './types';

const BASE = '/admin/expression';

export const expressionApi = {
  validate: (expression: string, signal?: AbortSignal) =>
    api.post<ExpressionValidateResponse>(`${BASE}/validate`, { expression }, signal),
  featureSchema: (featureKey: string, signal?: AbortSignal) =>
    api.get<FeatureExpressionSchema>(`/admin/features/${featureKey}/expression-schema`, signal),
  featureTest: (
    featureKey: string,
    payload: {
      expression: string;
      sourceBindings?: SourceBindings;
      externalApiBindings?: ExternalApiBinding[];
      scenario: FeatureExpressionScenario;
    },
  ) =>
    api.post<FeatureExpressionTestResponse>(
      `/admin/features/${featureKey}/expression/test`,
      payload,
    ),
};
