import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { api } from './api';

/**
 * Лёгкий кеш запросов: показывает последние данные и тихо обновляет их в фоне,
 * поэтому синхронизация не приводит к перезагрузке или миганию экрана.
 */
interface Entry {
  data: unknown;
  error: unknown;
  loading: boolean;
  fetchedAt: number;
  inFlight: Promise<void> | null;
  subscribers: Set<() => void>;
  snapshot: QuerySnapshot<unknown>;
}

export interface QuerySnapshot<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
}

const STALE_MS = 5_000;
const entries = new Map<string, Entry>();

function getEntry(path: string): Entry {
  let entry = entries.get(path);
  if (!entry) {
    entry = {
      data: undefined,
      error: null,
      loading: false,
      fetchedAt: 0,
      inFlight: null,
      subscribers: new Set(),
      snapshot: { data: undefined, error: null, loading: true },
    };
    entries.set(path, entry);
  }
  return entry;
}

function publish(entry: Entry): void {
  entry.snapshot = { data: entry.data, error: entry.error, loading: entry.loading };
  for (const subscriber of entry.subscribers) subscriber();
}

function load(path: string): Promise<void> {
  const entry = getEntry(path);
  if (entry.inFlight) return entry.inFlight;
  entry.loading = true;
  publish(entry);
  entry.inFlight = api<unknown>(path)
    .then(
      (data) => {
        entry.data = data;
        entry.error = null;
        entry.fetchedAt = Date.now();
      },
      (error: unknown) => {
        entry.error = error;
      },
    )
    .finally(() => {
      entry.loading = false;
      entry.inFlight = null;
      publish(entry);
    });
  return entry.inFlight;
}

const emptySnapshot: QuerySnapshot<never> = { data: undefined, error: null, loading: false };

/** path — адрес API и одновременно ключ кеша; null отключает запрос. */
export function useQuery<T>(path: string | null): QuerySnapshot<T> & { refetch: () => Promise<void> } {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!path) return () => undefined;
      const entry = getEntry(path);
      entry.subscribers.add(listener);
      return () => entry.subscribers.delete(listener);
    },
    [path],
  );
  const snapshot = useSyncExternalStore(subscribe, () =>
    path ? (getEntry(path).snapshot as QuerySnapshot<T>) : (emptySnapshot as QuerySnapshot<T>),
  );

  useEffect(() => {
    if (!path) return;
    const entry = getEntry(path);
    if (Date.now() - entry.fetchedAt > STALE_MS) void load(path);
  }, [path]);

  const refetch = useCallback(() => (path ? load(path) : Promise.resolve()), [path]);
  return { ...snapshot, refetch };
}

/**
 * Обновляет данные по началу пути. Открытые экраны перезагружают их сразу и
 * дожидаются ответа, остальные запросятся при следующем открытии.
 */
export async function invalidate(...prefixes: string[]): Promise<void> {
  const pending: Promise<void>[] = [];
  for (const [path, entry] of entries) {
    if (!prefixes.some((prefix) => path.startsWith(prefix))) continue;
    entry.fetchedAt = 0;
    if (entry.subscribers.size > 0) pending.push(load(path));
  }
  await Promise.all(pending);
}

export function clearQueries(): void {
  entries.clear();
}
