import {
  analyzeKeyCandidates,
  buildDuplicateReportRows,
  collectFieldPaths,
  createDuplicateReportCsv,
  detectCsvDelimiter,
  flattenSchemaFields,
  getPreferredKeyCandidate,
  getDuplicateGroups,
  inferSegmentSchema,
  parseCsvRecords,
  parseJsonRecords,
  resolveCsvDelimiter,
} from './segment-data-utils';

describe('segment import parsing', () => {
  it('parses CSV with a custom delimiter', () => {
    expect(parseCsvRecords('key;name;score\nu_1;Ada;10', ';')).toEqual([
      { key: 'u_1', name: 'Ada', score: 10 },
    ]);
  });

  it('preserves leading zeros and large identifiers while parsing typed columns', () => {
    const records = parseCsvRecords(
      'org.id,active,score\n0001,true,1.50\n1,false,2\n"9007199254740993",true,3',
    );
    expect(records).toEqual([
      { org: { id: '0001' }, active: true, score: 1.5 },
      { org: { id: 1 }, active: false, score: 2 },
      { org: { id: '9007199254740993' }, active: true, score: 3 },
    ]);
    expect(getDuplicateGroups(records, 'org.id')).toEqual([]);
  });

  it('handles UTF-8 BOMs and rejects ambiguous columns or dropped values', () => {
    expect(parseCsvRecords('\uFEFFid\n001')).toEqual([{ id: '001' }]);
    expect(() => parseCsvRecords('id,id\n001,002')).toThrow();
    expect(() => parseCsvRecords('id\n001,002')).toThrow();
    expect(() => parseCsvRecords('user.id,user\n001,002')).toThrow();
    expect(() => parseCsvRecords('id,items[0],items.note\n1,jacket,red')).toThrow();
    expect(() => parseCsvRecords('items.note,items[0]\nred,jacket')).toThrow();
    expect(parseCsvRecords('items[0].name,items[0].color\njacket,red')).toEqual([
      { items: [{ name: 'jacket', color: 'red' }] },
    ]);
  });

  it('does not round JSON identifiers without warning', () => {
    expect(() => parseJsonRecords('[{"id":9007199254740993}]')).toThrow();
    expect(parseJsonRecords('[{"id":"9007199254740993"}]')).toEqual([{ id: '9007199254740993' }]);
  });

  it('uses delimiters outside quoted headers', () => {
    expect(detectCsvDelimiter('"id, number";score')).toBe(';');
  });

  it('detects semicolon-delimited CSV files', () => {
    expect(detectCsvDelimiter('key;name;score\nu_1;Ada;10')).toBe(';');
  });

  it('resolves auto delimiter to the detected separator', () => {
    expect(resolveCsvDelimiter('key|name|score\nu_1|Ada|10', 'auto')).toBe('|');
  });
});

describe('segment key candidates and duplicate reports', () => {
  it('only considers addressable scalar fields present from the first row', () => {
    const records = [
      { user: { id: '01', 'meta.id': 1 }, 'user.id': 'other', flags: ['x'], absent: 'one' },
      { user: { id: '02' }, 'user.id': 'other', flags: ['y'], later: 'two' },
    ];
    expect(collectFieldPaths(records)).toEqual(['absent', 'user.id']);
    expect(analyzeKeyCandidates(records)).toEqual([
      expect.objectContaining({ path: 'user.id', sampleValue: '01', unique: true }),
    ]);
    expect(analyzeKeyCandidates([{ 'user.id': '01' }])).toEqual([]);
    expect(analyzeKeyCandidates([])).toEqual([]);
  });

  it('prefers unique identifier-like fields as key suggestions', () => {
    const records = [
      { id: 1, code: 'A-1', nombre: 'Ada', region_id: 16 },
      { id: 2, code: 'A-2', nombre: 'Beto', region_id: 16 },
      { id: 3, code: 'A-3', nombre: 'Carla', region_id: 16 },
    ];

    const analyses = analyzeKeyCandidates(records);

    expect(analyses[0]?.path).toBe('id');
    expect(analyses.find((candidate) => candidate.path === 'region_id')?.unique).toBe(false);
    expect(getPreferredKeyCandidate(analyses)?.path).toBe('id');
  });

  it('groups duplicate values for the selected field only', () => {
    const records = [
      { rbd: 1001, nombre: 'A' },
      { rbd: 1001, nombre: 'B' },
      { rbd: 2002, nombre: 'C' },
      { rbd: 3003, nombre: 'D' },
      { rbd: 3003, nombre: 'E' },
    ];

    expect(getDuplicateGroups(records, 'rbd')).toEqual([
      { value: '1001', count: 2, rowNumbers: [1, 2] },
      { value: '3003', count: 2, rowNumbers: [4, 5] },
    ]);
  });

  it('builds a duplicate report with the affected rows', () => {
    const records = [
      { rbd: 1001, nombre: 'A' },
      { rbd: 1001, nombre: 'B' },
      { rbd: 2002, nombre: 'C' },
    ];

    expect(buildDuplicateReportRows(records, 'rbd')).toEqual([
      {
        duplicateField: 'rbd',
        duplicateValue: '1001',
        occurrenceCount: 2,
        rowNumber: 1,
        recordJson: '{"rbd":1001,"nombre":"A"}',
      },
      {
        duplicateField: 'rbd',
        duplicateValue: '1001',
        occurrenceCount: 2,
        rowNumber: 2,
        recordJson: '{"rbd":1001,"nombre":"B"}',
      },
    ]);
  });

  it('exports a CSV report for duplicated values', () => {
    const records = [
      { rbd: 1001, nombre: 'A' },
      { rbd: 1001, nombre: 'B' },
      { rbd: 2002, nombre: 'C' },
    ];

    const csv = createDuplicateReportCsv(records, 'rbd');

    expect(csv).toContain('duplicateField');
    expect(csv).toContain('duplicateValue');
    expect(csv).toContain('1001');
    expect(csv).toContain('rowNumber');
  });
});

describe('segment schema inference', () => {
  it('normalizes inferred schema unions and keeps null values', () => {
    const schema = inferSegmentSchema([
      { telefono: 123, nombre: 'Ada' },
      { telefono: null, nombre: 'Beto' },
      { telefono: 'abc', nombre: 'Carla' },
    ]);

    expect(schema).toEqual({
      type: 'array',
      items: {
        type: 'object',
        properties: {
          telefono: {
            type: ['integer', 'string', 'null'],
          },
          nombre: {
            type: 'string',
          },
        },
        required: ['telefono', 'nombre'],
      },
    });
  });
});

describe('mixed and nested segment records', () => {
  it('keeps object and array constraints on mixed fields and exposes nullable columns', () => {
    const schema = inferSegmentSchema([{ x: [1], n: null }, { x: { a: true } }, { x: null }]);
    expect(schema.items).toMatchObject({
      properties: {
        x: {
          type: ['object', 'array', 'null'],
          properties: { a: { type: 'boolean' } },
          items: { type: 'integer' },
        },
      },
    });
    expect(flattenSchemaFields(schema)).toContainEqual({
      path: 'n',
      type: 'null',
      required: false,
      nullable: true,
    });
  });

  it('merges nested records and arrays, counting absent fields separately from nulls', () => {
    expect(
      inferSegmentSchema([
        { id: '0001', profile: { points: 1 }, tags: [], notes: null },
        { id: '0002', profile: { points: 2.5, active: false }, tags: [1, 'trial', null] },
        { id: '0003', profile: null, tags: ['other'] },
      ]),
    ).toEqual({
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'profile', 'tags'],
        properties: {
          id: { type: 'string' },
          profile: {
            type: ['object', 'null'],
            required: ['points'],
            properties: {
              points: { type: ['integer', 'number'] },
              active: { type: 'boolean' },
            },
          },
          tags: { type: 'array', items: { type: ['integer', 'string', 'null'] } },
          notes: { type: 'null' },
        },
      },
    });
  });

  it('preserves fields with names inherited from Object.prototype', () => {
    const records = JSON.parse('[{"__proto__":1,"constructor":"x","toString":null}]');
    expect(inferSegmentSchema(records)).toEqual({
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ['__proto__']: { type: 'integer' },
          constructor: { type: 'string' },
          toString: { type: 'null' },
        },
        required: ['__proto__', 'constructor', 'toString'],
      },
    });
  });
});
