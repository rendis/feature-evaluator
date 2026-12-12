import { describe, expect, it } from 'vitest';

import { buildActivityQuery, buildQuery } from './query-string';

describe('query parameters', () => {
  it('keeps meaningful falsey values, repeated tags and literal search terms', () => {
    const params = new URLSearchParams(
      buildQuery({
        page: 0,
        enabled: false,
        tags: ['a b', 'c&d'],
        search: 'all',
        missing: undefined,
      }),
    );
    expect([...params.entries()]).toEqual([
      ['page', '0'],
      ['enabled', 'false'],
      ['tags', 'a b'],
      ['tags', 'c&d'],
      ['search', 'all'],
    ]);
    expect(buildQuery({ a: '', b: null, c: [], d: undefined })).toBe('');
  });

  it.each(['2026-04-04', '2026-09-06', '2026-12-12'])(
    'uses inclusive local bounds for %s',
    (day) => {
      const params = new URLSearchParams(buildActivityQuery({ from: day, to: day }));
      const [y, m, d] = day.split('-').map(Number);
      expect(params.get('from')).toBe(new Date(y, m - 1, d).toISOString());
      // The last hour can occur twice when daylight saving time ends.
      const nextMidnight = new Date(y, m - 1, d + 1);
      const lastMillisecond = new Date(nextMidnight.getTime() - 1);
      expect(params.get('to')).toBe(lastMillisecond.toISOString().replace('Z', '999Z'));
      expect(lastMillisecond.getDate()).toBe(d);
    },
  );

  it('leaves explicit timestamps untouched', () => {
    const from = '2026-04-05T01:00:00+02:00';
    const params = new URLSearchParams(buildActivityQuery({ from }));
    expect(params.get('from')).toEqual(from);
    expect(params.has('to')).toBe(false);
  });
});
