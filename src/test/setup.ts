// The app expects a browser's storage as soon as it's imported
const makeStorage = () => {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, String(value)); },
    removeItem: (key: string) => { items.delete(key); },
    clear: () => items.clear()
  };
};
Object.assign(globalThis, { localStorage: makeStorage(), sessionStorage: makeStorage() });
