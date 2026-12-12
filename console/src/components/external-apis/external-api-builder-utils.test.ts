import {
  buildParamCatalog,
  buildResponseValidationFromDraft,
  collectSecretKeys,
  createEmptyExternalApi,
  createExternalApiDraft,
  detectDraftVariables,
  draftVariablesToExpressionVariables,
  draftVariablesToParams,
  inferJsonSchema,
  inferJsonSchemaFromText,
  jsonSchemaToExample,
  jsonToVisualNodes,
  parseParamInputValue,
  visualNodesToJson,
} from './external-api-builder-utils';

describe('variable detection', () => {
  it('restores expression inputs from a server response without optional headers', () => {
    const api = createEmptyExternalApi();
    api.expressionVariables = [{ name: 'minimum', type: 'number', required: true }];
    Reflect.deleteProperty(api.request, 'headers');
    const draft = createExternalApiDraft(api);
    expect(draft.headers).toEqual([]);
    expect(draftVariablesToExpressionVariables(draft.variables)).toEqual(api.expressionVariables);
  });

  it('detects url params by domain, path, and query while preserving optional flags', () => {
    const params = buildParamCatalog(
      {
        method: 'POST',
        urlTemplate:
          'https://api.{{env}}.example.com/v1/users/{{user_id}}?campus={{campus_code}}&page={{page}}',
        headers: [{ keyTemplate: 'Authorization', valueTemplate: 'Bearer {{secret.api_token}}' }],
        bodyTemplate: {
          enabled: '{{is_enabled}}',
        },
      },
      [{ name: 'page', type: 'number', required: false, locations: ['url'], urlKind: 'query' }],
    );

    expect(params).toEqual([
      { name: 'campus_code', type: 'any', required: false, locations: ['url'], urlKind: 'query' },
      { name: 'env', type: 'any', required: true, locations: ['url'], urlKind: 'domain' },
      { name: 'is_enabled', type: 'any', required: false, locations: ['body'] },
      { name: 'page', type: 'number', required: false, locations: ['url'], urlKind: 'query' },
      { name: 'user_id', type: 'any', required: true, locations: ['url'], urlKind: 'path' },
    ]);
  });

  it('collects referenced secret keys only once', () => {
    expect(
      collectSecretKeys({
        method: 'GET',
        urlTemplate: 'https://api.example.com?token={{secret.api_token}}',
        headers: [{ keyTemplate: 'Authorization', valueTemplate: 'Bearer {{secret.api_token}}' }],
        bodyTemplate: {
          nested: '{{secret.secondary}}',
        },
      }),
    ).toEqual(['api_token', 'secondary']);
  });
});

describe('body conversion', () => {
  it('round-trips visual nodes back to JSON', () => {
    const source = {
      campus_code: '{{campus_code}}',
      enabled: true,
      filters: [{ field: 'user_id', value: '{{user_id}}' }],
    };

    const nodes = jsonToVisualNodes(source);

    expect(visualNodesToJson(nodes, 'object')).toEqual(source);
  });

  it('builds a sample object from a json schema', () => {
    expect(
      jsonSchemaToExample({
        type: 'object',
        properties: {
          approved: { type: 'boolean' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                code: { type: 'string' },
              },
            },
          },
        },
      }),
    ).toEqual({
      approved: false,
      items: [{ code: '' }],
    });
  });

  it('keeps plain any inputs as strings unless they look like json', () => {
    expect(parseParamInputValue('1436300002', 'any')).toBe('1436300002');
    expect(parseParamInputValue('{"approved":true}', 'any')).toEqual({ approved: true });
    expect(parseParamInputValue('[1,2,3]', 'any')).toEqual([1, 2, 3]);
    expect(parseParamInputValue('"campus"', 'any')).toBe('campus');
    expect(parseParamInputValue('true', 'any')).toBe(true);
  });
});

describe('manual variable persistence', () => {
  it('preserves manual variables while re-detecting request placeholders', () => {
    const variables = detectDraftVariables(
      {
        method: 'POST',
        url: 'https://api.example.com/users/{{user_id}}',
        headers: [],
        bodyMode: 'json',
        bodyRaw: '{\n  "enabled": "{{is_enabled}}"\n}',
        bodyVisual: [],
        variables: {
          campus_code: {
            origin: 'manual',
            type: 'string',
            required: true,
            locations: new Set(),
          },
        },
      },
      {
        campus_code: {
          origin: 'manual',
          type: 'string',
          required: true,
          locations: new Set(),
        },
      },
    );

    expect(draftVariablesToParams(variables)).toEqual([
      { name: 'is_enabled', type: 'any', required: false, locations: ['body'] },
      { name: 'user_id', type: 'any', required: true, locations: ['url'], urlKind: 'path' },
    ]);
    expect(draftVariablesToExpressionVariables(variables)).toEqual([
      { name: 'campus_code', type: 'string', required: true },
    ]);
  });
});

describe('response schema inference', () => {
  it.each([
    ['user@example.test', 'email'],
    ['https://example.test/items', 'uri'],
    ['example.com', 'hostname'],
    ['550e8400-e29b-41d4-a716-446655440000', 'uuid'],
    ['2024-02-29', 'date'],
    ['2024-02-29T14:05:07Z', 'date-time'],
    ['12:34:56+02:00', 'time'],
    ['192.0.2.1', 'ipv4'],
    ['2001:db8::1', 'ipv6'],
  ])('keeps the %s format when all non-null values agree', (value, format) => {
    expect(inferJsonSchema([value, null])).toEqual({
      type: 'array',
      items: { type: ['string', 'null'], format },
    });
  });

  it('keeps empty containers, numeric widening and nullable unions without duplicate branches', () => {
    const sample = { blank: {}, empty: [], scores: [1, 2.5], mixed: [1, 'word', null, 2] };
    expect(inferJsonSchemaFromText(JSON.stringify(sample))).toEqual({
      parsed: sample,
      schema: {
        type: 'object',
        required: ['blank', 'empty', 'scores', 'mixed'],
        properties: {
          blank: { type: 'object' },
          empty: { type: 'array', items: false },
          scores: { type: 'array', items: { type: 'number' } },
          mixed: {
            type: 'array',
            items: { anyOf: [{ type: 'integer' }, { type: 'string' }, { type: 'null' }] },
          },
        },
      },
    });
  });

  it('omits inconsistent formats and requires only fields present on every object', () => {
    expect(inferJsonSchema([{ code: '2024-02-29', note: 'ok' }, { code: 'unknown' }])).toEqual({
      type: 'array',
      items: {
        type: 'object',
        required: ['code'],
        properties: { code: { type: 'string' }, note: { type: 'string' } },
      },
    });
  });

  it('preserves an existing schema on unrelated edits and infers a replacement for a changed sample', () => {
    const api = createEmptyExternalApi();
    const schema = {
      type: 'object',
      properties: {
        optional: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 0 }] },
        active: { type: ['null', 'boolean'] },
      },
    };
    api.responseValidation.body.schema = schema;
    const draft = createExternalApiDraft(api);
    expect(JSON.parse(draft.responseSchema)).toEqual({ optional: 0, active: false });
    draft.expression = 'response.body.optional == 1';
    expect(buildResponseValidationFromDraft(draft).body).toEqual({
      schema,
      sampleResponseText: '',
      expression: draft.expression,
    });
    draft.responseSchema = '{"approved":true}';
    expect(buildResponseValidationFromDraft(draft).body.schema).toEqual({
      type: 'object',
      required: ['approved'],
      properties: { approved: { type: 'boolean' } },
    });
  });
});
