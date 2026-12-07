import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { SyncState, TripRevision } from '../../shared/types';
import { getWebApp } from '../lib/telegram';
import { api, ApiError } from '../services/api';
import { invalidate } from '../services/queryStore';

const TRIP_POLL_MS = 12_000;
const GLOBAL_POLL_MS = 15_000;

/**
 * Опрос ограничен одной функцией и лёгкими запросами, поэтому переход на push
 * потребует заменить только этот файл: экраны реагируют на invalidate(), а не на таймер.
 */
function useActiveInterval(callback: () => void, intervalMs: number, enabled: boolean): void {
  const ref = useRef(callback);
  ref.current = callback;

  useEffect(() => {
    if (!enabled) return;
    let timer: number | null = null;
    let active = !document.hidden;

    const stop = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    };
    const start = () => {
      stop();
      timer = window.setInterval(() => ref.current(), intervalMs);
    };
    // При возвращении в приложение данные обновляются сразу, а не через интервал.
    const resume = () => {
      if (active && timer !== null) return;
      active = true;
      ref.current();
      start();
    };
    const pause = () => {
      active = false;
      stop();
    };
    const onVisibility = () => (document.hidden ? pause() : resume());

    if (active) start();
    document.addEventListener('visibilitychange', onVisibility);
    const app = getWebApp();
    app?.onEvent('activated', resume);
    app?.onEvent('deactivated', pause);

    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      app?.offEvent('activated', resume);
      app?.offEvent('deactivated', pause);
    };
  }, [enabled, intervalMs]);
}

/** Проверяет revision поездки и загружает данные, только если она изменилась. */
export function useTripSync(tripId: string, knownRevision: number | undefined): { failed: boolean } {
  const [failed, setFailed] = useState(false);
  const known = useRef(knownRevision);
  known.current = knownRevision;

  useActiveInterval(
    () => {
      api<TripRevision>(`/trips/${tripId}/revision`)
        .then(({ revision }) => {
          setFailed(false);
          if (known.current === undefined || revision !== known.current) {
            known.current = revision;
            void invalidate(`/trips/${tripId}`);
          }
        })
        .catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 403) void invalidate(`/trips/${tripId}`);
          else setFailed(true);
        });
    },
    TRIP_POLL_MS,
    knownRevision !== undefined,
  );

  return { failed };
}

/** Для главных экранов: отслеживает поездки и личные события (заявки, приглашения). */
export function useGlobalSync(enabled: boolean): void {
  const last = useRef<SyncState | null>(null);
  useActiveInterval(
    () => {
      api<SyncState>('/sync')
        .then((state) => {
          const previous = last.current;
          last.current = state;
          if (!previous) return;
          if (previous.trips !== state.trips) void invalidate('/trips');
          if (previous.personal !== state.personal) {
            void invalidate('/friends', '/trip-invites', '/trips');
          }
        })
        .catch(() => undefined);
    },
    GLOBAL_POLL_MS,
    enabled,
  );
}

const onlineListeners = new Set<() => void>();
window.addEventListener('online', () => onlineListeners.forEach((listener) => listener()));
window.addEventListener('offline', () => onlineListeners.forEach((listener) => listener()));

export function useOnline(): boolean {
  return useSyncExternalStore(
    (listener) => {
      onlineListeners.add(listener);
      return () => onlineListeners.delete(listener);
    },
    () => navigator.onLine,
  );
}
