import { clear, createStore, del, entries, get, set, type UseStore } from "idb-keyval";

export interface KeyValueStore {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  entries<T = unknown>(): Promise<readonly (readonly [string, T])[]>;
  clear(): Promise<void>;
}

export function createMemoryKeyValueStore(): KeyValueStore {
  const data = new Map<string, unknown>();
  return {
    get: async <T>(key: string) => data.get(key) as T | undefined,
    set: async (key, value) => void data.set(key, value),
    del: async (key) => void data.delete(key),
    entries: async <T = unknown>() => Array.from(data.entries()) as [string, T][],
    clear: async () => data.clear(),
  };
}

/**
 * IndexedDB key-value store backed by `idb-keyval`, gracefully falling back to
 * in-memory storage if IndexedDB is unavailable or blocked.
 */
export function createIdbKeyValueStore(dbName = "recorder-storage", storeName = "kv"): KeyValueStore {
  if (typeof indexedDB === "undefined") return createMemoryKeyValueStore();

  let customStore: UseStore | null = null;
  const fallback = createMemoryKeyValueStore();

  const withStore = async <T>(idbOp: (store: UseStore) => Promise<T>, fallbackOp: () => Promise<T>): Promise<T> => {
    try {
      customStore ??= createStore(dbName, storeName);
      return await idbOp(customStore);
    } catch {
      return fallbackOp();
    }
  };

  return {
    get: <T>(key: string) =>
      withStore(
        (s) => get<T>(key, s),
        () => fallback.get<T>(key),
      ),
    set: (key, value) =>
      withStore(
        (s) => set(key, value, s),
        () => fallback.set(key, value),
      ),
    del: (key) =>
      withStore(
        (s) => del(key, s),
        () => fallback.del(key),
      ),
    entries: <T = unknown>() =>
      withStore(
        (s) => entries<string, T>(s),
        () => fallback.entries<T>(),
      ),
    clear: () =>
      withStore(
        (s) => clear(s),
        () => fallback.clear(),
      ),
  };
}
