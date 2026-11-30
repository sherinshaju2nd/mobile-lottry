/**
 * Tiny module-level TTL cache with in-flight de-duplication, so several screens asking for
 * the same Supabase data within a short time share one network request.
 * Only successful loads are cached; a loader that throws leaves the cache empty.
 */

interface CacheEntry {
  value: unknown;
  fetchedAt: number;
}

interface PendingLoad {
  promise: Promise<unknown>;
  startedAt: number;
}

const entries = new Map<string, CacheEntry>();
const inFlight = new Map<string, PendingLoad>();
// Bumped on every invalidation so a load that started before it can't store stale data.
const generations = new Map<string, number>();

const getGeneration = (key: string): number => generations.get(key) ?? 0;

export const getCached = <T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> => {
  const hit = entries.get(key);
  if (hit && Date.now() - hit.fetchedAt < ttlMs) return Promise.resolve(hit.value as T);

  const pending = inFlight.get(key);
  if (pending) return pending.promise as Promise<T>;

  const generation = getGeneration(key);
  const load = async (): Promise<T> => {
    try {
      const value = await loader();
      if (getGeneration(key) === generation) {
        entries.set(key, { value, fetchedAt: Date.now() });
      }
      return value;
    } finally {
      if (inFlight.get(key)?.promise === promise) inFlight.delete(key);
    }
  };
  const promise: Promise<T> = load();
  inFlight.set(key, { promise, startedAt: Date.now() });
  return promise;
};

/** True when `key` holds data younger than `ttlMs` and no load is replacing it. */
export const isCachedFresh = (key: string, ttlMs: number): boolean => {
  const hit = entries.get(key);
  return Boolean(hit) && !inFlight.has(key) && Date.now() - (hit?.fetchedAt ?? 0) < ttlMs;
};

export interface InvalidateOptions {
  /** Keep data fetched (or a load started) less than this many ms ago. */
  keepIfYoungerThanMs?: number;
}

export const invalidateCached = (key: string, { keepIfYoungerThanMs }: InvalidateOptions = {}): void => {
  if (keepIfYoungerThanMs !== undefined) {
    const now = Date.now();
    const hit = entries.get(key);
    const pending = inFlight.get(key);
    if (hit && now - hit.fetchedAt < keepIfYoungerThanMs) return;
    if (!hit && pending && now - pending.startedAt < keepIfYoungerThanMs) return;
  }
  generations.set(key, getGeneration(key) + 1);
  entries.delete(key);
  inFlight.delete(key);
};

/** Invalidates every key that starts with `prefix`. */
export const invalidateCachedByPrefix = (prefix: string, options: InvalidateOptions = {}): void => {
  const keys = new Set([...entries.keys(), ...inFlight.keys()]);
  for (const key of keys) {
    if (key.startsWith(prefix)) invalidateCached(key, options);
  }
};

/**
 * Patches a cached value in place (keeping its age). A load still in flight may predate the
 * change, so it is discarded instead of being cached.
 */
export const updateCached = <T>(key: string, updater: (value: T) => T): void => {
  if (inFlight.has(key)) {
    invalidateCached(key);
    return;
  }
  const hit = entries.get(key);
  if (hit) entries.set(key, { ...hit, value: updater(hit.value as T) });
};
