// "new" is a valid API key and also the creation route. A tilde cannot
// occur in a resource key. Keep the escape local to the console URL.
const readKey = (key: string) => (key === '~new' ? 'new' : key);
const writeKey = (key: string) => (key === 'new' ? '~new' : key);

export const featureKeyParams = {
  parse: ({ featureKey }: { featureKey: string }) => ({ featureKey: readKey(featureKey) }),
  stringify: ({ featureKey }: { featureKey: string }) => ({ featureKey: writeKey(featureKey) }),
};

export const integrationKeyParams = {
  parse: ({ key }: { key: string }) => ({ key: readKey(key) }),
  stringify: ({ key }: { key: string }) => ({ key: writeKey(key) }),
};
