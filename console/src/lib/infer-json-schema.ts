import { z } from 'zod';

type Schema = Record<string, unknown>;
type Target = 'segment' | 'response';
const TYPE_ORDER = ['integer', 'number', 'string', 'boolean', 'object', 'array', 'null'];

const dateTime = z.regexes.datetime({ offset: true, local: true });
const uuid = z.regexes.uuid();
const uri = z.url();

function stringFormat(value: string): string | undefined {
  if (z.regexes.date.test(value)) return 'date';
  if (dateTime.test(value.replace(' ', 'T'))) return 'date-time';
  if (/^\d{2}:\d{2}/.test(value) && dateTime.test('2000-01-01T' + value)) return 'time';
  if (z.regexes.email.test(value)) return 'email';
  if (uuid.test(value)) return 'uuid';
  if (z.regexes.ipv4.test(value)) return 'ipv4';
  if (z.regexes.ipv6.test(value)) return 'ipv6';
  if (/^(?:[a-z][\w+.-]*:\/\/|mailto:|urn:|tel:)/i.test(value) && uri.safeParse(value).success)
    return 'uri';
  if (value === 'localhost' || z.regexes.domain.test(value)) return 'hostname';
}

function inferObjects(objects: Schema[], target: Target): Schema {
  const fields = new Map<string, unknown[]>();
  for (const object of objects) {
    for (const [name, value] of Object.entries(object)) {
      const samples = fields.get(name) ?? [];
      samples.push(value);
      fields.set(name, samples);
    }
  }
  if (!fields.size) return { type: 'object' };

  const required: string[] = [];
  const properties = Object.fromEntries(
    [...fields].map(([name, samples]) => {
      if (samples.length === objects.length) required.push(name);
      return [name, inferGroup(samples, target)];
    }),
  );
  return { type: 'object', properties, ...(required.length ? { required } : {}) };
}

function sampleType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';
  return typeof value;
}

function inferGroup(values: unknown[], target: Target): Schema {
  const types = new Set(values.map(sampleType));
  if (target === 'response' && types.has('number')) types.delete('integer');
  const branches = [...types].map((type): Schema => {
    if (type === 'object') {
      return inferObjects(
        values.filter((v): v is Schema => sampleType(v) === 'object'),
        target,
      );
    }
    if (type === 'array') {
      const items = values.filter(Array.isArray).flat();
      return { type, items: items.length ? inferGroup(items, target) : false };
    }
    if (type === 'string') {
      const strings = values.filter((value) => typeof value === 'string');
      const format = stringFormat(strings[0]);
      if (format && strings.every((value) => stringFormat(value) === format))
        return { type, format };
    }
    return { type };
  });

  if (branches.length === 1) return branches[0];
  if (target === 'response' && branches.length > (types.has('null') ? 2 : 1)) {
    return { anyOf: branches };
  }
  // Segment fields use ordered type unions. Each keyword applies only to its own type.
  return Object.assign({}, ...branches, { type: TYPE_ORDER.filter((type) => types.has(type)) });
}

export function inferSampleSchema(value: unknown, target: Target): Schema {
  return inferGroup([value], target);
}
