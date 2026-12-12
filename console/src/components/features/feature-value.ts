import type { ValueType } from '@/api/types';

export function parseFeatureValue(raw: string, type: ValueType): unknown {
  if (type === 'string') return raw;
  if (type === 'boolean') {
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return undefined;
  }
  if (!raw.trim()) return undefined;
  if (type === 'number') {
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
  }
  try {
    return (
      JSON.parse(raw, (_key, value: unknown) => {
        if (typeof value === 'number' && !Number.isFinite(value)) {
          throw new RangeError('JSON number is out of range');
        }
        return value;
      }) ?? undefined
    );
  } catch {
    return undefined;
  }
}

export function stringifyFeatureValue(value: unknown, type: ValueType): string {
  if (type === 'json') return JSON.stringify(value, null, 2) ?? '';
  return String(value ?? '');
}
