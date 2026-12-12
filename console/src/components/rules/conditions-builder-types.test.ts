import {
  emptyExternalApiCondition,
  emptySegmentCondition,
  emptySegmentFieldOp,
  emptyStaticCondition,
  isGroupComplete,
  emptyGroup,
  extractBuilderRoot,
  updateCondition,
  serializeConditionTree,
  withBuilderMetadata,
  withoutBuilderMetadata,
} from './conditions-builder-types';

import type { BuilderGroup, BuilderInputRef } from './conditions-builder-types';

describe('Condition tree segment bindings', () => {
  it('serializes static and segment conditions and collects bindings', () => {
    const root: BuilderGroup = {
      id: 'root',
      kind: 'group',
      connector: 'and',
      items: [
        {
          id: 'condition-1',
          kind: 'condition',
          conditionKind: 'static',
          left: {
            refKind: 'input',
            category: 'headers',
            path: 'headers.tenantId',
            label: 'Tenant ID',
            type: 'string',
          },
          operator: '==',
          rightLiteral: 'abc',
        },
        {
          id: 'condition-2',
          kind: 'condition',
          conditionKind: 'segment',
          segmentKey: 'students',
          segmentName: 'Students',
          lookupInputRef: {
            refKind: 'input',
            category: 'derived',
            path: 'derived.userId',
            label: 'User ID',
            type: 'string',
          },
          fieldOps: [
            {
              id: 'op-1',
              fieldPath: 'status',
              fieldLabel: 'Status',
              fieldType: 'string',
              operator: '==',
              rightMode: 'literal',
              rightLiteral: 'active',
              rightInputRef: null,
            },
          ],
          fieldOpsConnector: 'and',
        },
      ],
    };

    const result = serializeConditionTree(root);

    expect(result.expression).toBe('headers.tenantId == "abc" && students.status == "active"');
    expect(result.sourceBindings).toEqual({
      segments: [{ segmentKey: 'students', lookupPath: 'derived.userId' }],
    });
    expect(result.externalApiBindings).toEqual([]);
  });
});

describe('Condition tree external API bindings', () => {
  it('serializes externalApi conditions with bindings', () => {
    const root: BuilderGroup = {
      id: 'root',
      kind: 'group',
      connector: 'and',
      items: [
        {
          id: 'condition-1',
          kind: 'condition',
          conditionKind: 'externalApi',
          externalApiKey: 'payment-validator',
          externalApiName: 'Payment Validator',
          cacheEnabled: true,
          cacheTTL: 120,
          paramMappings: [
            {
              paramName: 'userId',
              paramType: 'string',
              required: true,
              mode: 'input',
              inputRef: {
                refKind: 'input',
                category: 'headers',
                path: 'headers.userId',
                label: 'User ID',
                type: 'string',
              },
              literalValue: '',
            },
          ],
          negate: false,
        },
      ],
    };

    const result = serializeConditionTree(root);

    expect(result.expression).toBe('externalApi("payment-validator")');
    expect(result.externalApiBindings).toEqual([
      {
        externalApiKey: 'payment-validator',
        paramMappings: [
          {
            paramName: 'userId',
            mode: 'input',
            inputPath: 'headers.userId',
            literalValue: '',
          },
        ],
        failMode: 'open',
        cacheEnabled: true,
        cacheTTL: 120,
      },
    ]);
  });
});

describe('Condition tree metadata', () => {
  it('stores and restores builder metadata without leaking stale keys', () => {
    const root: BuilderGroup = {
      id: 'root',
      kind: 'group',
      connector: 'or',
      items: [],
    };

    const metadata = withBuilderMetadata({ other: 'value' }, root);

    expect(extractBuilderRoot(metadata)).toEqual({
      ...root,
      items: expect.any(Array),
    });
    expect(withoutBuilderMetadata(metadata)).toEqual({ other: 'value' });
  });
});

it('shares one failure policy and mappings across branches without changing negation', () => {
  const first = { ...emptyExternalApiCondition(), externalApiKey: 'eligible' };
  const second = { ...emptyExternalApiCondition(), negate: true };
  const child = { ...emptyGroup(), items: [second] };
  const root = { ...emptyGroup('or'), items: [first, child] };
  const linked = updateCondition(root, second, {
    ...second,
    externalApiKey: 'eligible',
    failMode: 'open',
  });
  const tree = serializeConditionTree(linked);
  expect(tree.expression).toContain('!externalApi("eligible")');
  expect(tree.externalApiBindings).toMatchObject([{ failMode: 'closed' }]);
  const changed = updateCondition(
    linked,
    { ...second, externalApiKey: 'eligible' },
    {
      ...second,
      externalApiKey: 'eligible',
      failMode: 'open',
      cacheEnabled: true,
      cacheTTL: 60,
    },
  );
  expect(serializeConditionTree(changed)).toMatchObject({
    expression: tree.expression,
    externalApiBindings: [{ failMode: 'open', cacheEnabled: true, cacheTTL: 60 }],
  });
});

const field = (path: string, type: BuilderInputRef['type'] = 'string'): BuilderInputRef => ({
  refKind: 'input',
  category: 'requestBody',
  label: path,
  path,
  type,
});

describe('typed rule expressions', () => {
  it('round trips precise integers and intentional empty strings', () => {
    const number = {
      ...emptyStaticCondition(),
      left: field('user.id', 'number'),
      operator: 'in' as const,
      rightLiteral: '9007199254740993, -2, 0.2',
    };
    const empty = { ...emptyStaticCondition(), left: field('user.email') };
    const root = { ...emptyGroup(), items: [number, empty] };
    expect(isGroupComplete(root)).toBe(true);
    expect(serializeConditionTree(root).expression).toBe(
      'user.id in [9007199254740993, -2, 0.2] && user.email == ""',
    );
  });
  it.each(['', '2,', '1,,2', 'NaN', '88j', '0x12', '01', '1e999'])(
    'does not turn an invalid number into zero (%s)',
    (value) => {
      const number = {
        ...emptyStaticCondition(),
        left: field('user.id', 'number'),
        operator: 'in' as const,
        rightLiteral: value,
      };
      const root = { ...emptyGroup(), items: [number] };
      expect(isGroupComplete(root)).toBe(false);
      expect(serializeConditionTree(root).expression).toBe('');
    },
  );
  it('preserves the advanced expression when any saved branch cannot be reconstructed', () => {
    const bad = { ...emptyStaticCondition(), operator: 'future' };
    const root = { ...emptyGroup(), items: [emptyStaticCondition(), bad] };
    expect(extractBuilderRoot({ conditionsBuilder: { version: 2, root } })).toBeNull();
  });
});

describe('segment conditions restored from server metadata', () => {
  it('retains segment operations from server trees without an operation id', () => {
    const segment = {
      ...emptySegmentCondition(),
      segmentKey: 'students',
      lookupInputRef: field('requestBody.id'),
      fieldOps: [
        {
          fieldPath: 'tier',
          fieldType: 'string',
          operator: '==',
          rightMode: 'input',
          rightInputRef: field('requestBody.tier'),
        },
      ],
    };
    const root = extractBuilderRoot({
      conditionsBuilder: { version: 2, root: { ...emptyGroup(), items: [segment] } },
    });
    expect(root).not.toBeNull();
    if (!root) return;
    expect(isGroupComplete(root)).toBe(true);
    expect(serializeConditionTree(root).expression).toBe('students.tier == requestBody.tier');
  });
  it('shares one lookup input across repeated segment conditions and preserves their comparisons', () => {
    const first = {
      ...emptySegmentCondition(),
      segmentKey: 'accounts',
      lookupInputRef: field('requestBody.accountId'),
      fieldOps: [
        {
          ...emptySegmentFieldOp(),
          fieldPath: 'plan',
          fieldType: 'string' as const,
          rightLiteral: 'pro',
        },
      ],
    };
    const second = {
      ...emptySegmentCondition(),
      fieldOps: [
        {
          ...emptySegmentFieldOp(),
          fieldPath: 'status',
          fieldType: 'string' as const,
          rightLiteral: 'active',
        },
      ],
    };
    const group = { ...emptyGroup(), items: [first, { ...emptyGroup('or'), items: [second] }] };
    const selected = updateCondition(group, second, { ...second, segmentKey: 'accounts' });
    expect(isGroupComplete(selected)).toBe(true);
    expect(serializeConditionTree(selected).sourceBindings.segments).toEqual([
      { segmentKey: 'accounts', lookupPath: 'requestBody.accountId' },
    ]);
    const updated = updateCondition(selected, first, {
      ...first,
      lookupInputRef: field('requestBody.orgId'),
    });
    const { expression, sourceBindings } = serializeConditionTree(updated);
    expect(sourceBindings.segments).toEqual([
      { segmentKey: 'accounts', lookupPath: 'requestBody.orgId' },
    ]);
    expect(expression).toContain('accounts.plan == "pro"');
    expect(expression).toContain('accounts.status == "active"');
  });
});
