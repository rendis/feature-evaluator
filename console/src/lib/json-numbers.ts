// JSON.parse converts all numbers to doubles before passing them to the reviver.
// Reject rounded integers at data-entry boundaries where they could select the wrong ID.
export function isUnsafeNumber(value: number) {
  return !Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value));
}

export function parseJsonWithSafeIntegers(text: string): unknown {
  return JSON.parse(text, (_, value: unknown) => {
    if (typeof value === 'number' && isUnsafeNumber(value)) {
      throw new RangeError('Quote large identifiers in JSON');
    }
    return value;
  });
}
