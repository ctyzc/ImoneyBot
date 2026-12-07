import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { AuthResponse, Me } from '../../../shared/types';
import { Button, ErrorState, Spinner } from '../../components/ui';
import { t } from '../../lib/i18n';
import { navigate } from '../../lib/router';
import { getWebApp } from '../../lib/telegram';
import { applyAppearance } from '../../lib/theme';
import { api, ApiError, setSessionRefresher, setSessionToken } from '../../services/api';

interface AuthContextValue {
  me: Me;
  setMe: (me: Me) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth outside AuthProvider');
  return value;
}

export function useMe(): Me {
  return useAuth().me;
}

/** Dev-экран попадает только в сборку `vite dev`: в production условие вычисляется на этапе сборки. */
const DevLogin = import.meta.env.DEV ? lazy(() => import('./DevLogin')) : null;

type State =
  | { status: 'loading' }
  | { status: 'ready'; me: Me }
  | { status: 'failed'; error: unknown }
  | { status: 'outside-telegram' };

function openStartParam(startParam: string | null | undefined): void {
  if (!startParam) return;
  if (startParam.startsWith('friend_')) {
    navigate(`/invite/friend/${encodeURIComponent(startParam.slice('friend_'.length))}`, { replace: true });
  } else if (startParam.startsWith('trip_')) {
    navigate(`/invite/trip/${encodeURIComponent(startParam.slice('trip_'.length))}`, { replace: true });
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: 'loading' });

  const accept = useCallback((auth: AuthResponse) => {
    setSessionToken(auth.token);
    applyAppearance(auth.me.theme, auth.me.accentColor);
    setState({ status: 'ready', me: auth.me });
  }, []);

  const signIn = useCallback(async () => {
    const initData = getWebApp()?.initData;
    if (!initData) {
      setState({ status: 'outside-telegram' });
      return;
    }
    setState({ status: 'loading' });
    try {
      // Серверу уходят исходные подписанные данные; initDataUnsafe не используется для авторизации.
      const auth = await api<AuthResponse>('/auth/telegram', { method: 'POST', body: { initData } });
      accept(auth);
      openStartParam(auth.startParam);
    } catch (error) {
      setState({ status: 'failed', error });
    }
  }, [accept]);

  useEffect(() => {
    void signIn();
    setSessionRefresher(async () => {
      const initData = getWebApp()?.initData;
      if (!initData) return false;
      setSessionRefresher(null);
      try {
        const auth = await api<AuthResponse>('/auth/telegram', { method: 'POST', body: { initData } });
        setSessionToken(auth.token);
        return true;
      } catch (error) {
        setState({ status: 'failed', error });
        return false;
      }
    });
    return () => setSessionRefresher(null);
  }, [signIn]);

  const value = useMemo<AuthContextValue | null>(() => {
    if (state.status !== 'ready') return null;
    return { me: state.me, setMe: (me) => setState({ status: 'ready', me }) };
  }, [state]);

  if (state.status === 'loading') {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner label={t('auth.loading')} />
      </div>
    );
  }

  if (state.status === 'outside-telegram') {
    if (DevLogin) {
      return (
        <Suspense fallback={<Spinner />}>
          <DevLogin onAuth={accept} />
        </Suspense>
      );
    }
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
        <ShieldAlert size={36} className="mb-4 text-accent-ink" aria-hidden />
        <h1 className="text-xl font-bold">{t('auth.onlyTelegramTitle')}</h1>
        <p className="mt-2 max-w-xs text-sm text-ink-2">{t('auth.onlyTelegramText')}</p>
      </div>
    );
  }

  if (state.status === 'failed') {
    const unrecoverable = state.error instanceof ApiError && state.error.status === 401;
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
        <h1 className="text-xl font-bold">{t('auth.failedTitle')}</h1>
        {unrecoverable ? (
          <p className="mt-2 max-w-xs text-sm text-ink-2">{t('auth.reopenText')}</p>
        ) : (
          <ErrorState error={state.error} />
        )}
        {!unrecoverable && <Button onClick={() => void signIn()}>{t('common.retry')}</Button>}
      </div>
    );
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
