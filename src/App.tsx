import { Component, lazy, Suspense, type ReactNode } from 'react';
import { Luggage, Settings, Users, WifiOff, type LucideIcon } from 'lucide-react';
import { Button, cx, Spinner, ToastHost } from './components/ui';
import { AuthProvider } from './features/auth/AuthProvider';
import { useGlobalSync, useOnline } from './hooks/useSync';
import { errorText, t, type TextKey } from './lib/i18n';
import { goBack, matchPath, navigate, useBackHandler, usePathname } from './lib/router';
import { Home } from './pages/Home';

const FriendsPage = lazy(() => import('./pages/Friends'));
const SettingsPage = lazy(() => import('./pages/Settings'));
const TripPage = lazy(() => import('./pages/Trip'));
const FriendInvitePage = lazy(() => import('./pages/Invites').then((module) => ({ default: module.FriendInvitePage })));
const TripInvitePage = lazy(() => import('./pages/Invites').then((module) => ({ default: module.TripInvitePage })));

const NAV_ITEMS: { path: string; label: TextKey; icon: LucideIcon }[] = [
  { path: '/', label: 'nav.trips', icon: Luggage },
  { path: '/friends', label: 'nav.friends', icon: Users },
  { path: '/settings', label: 'nav.settings', icon: Settings },
];

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="max-w-xs text-sm text-ink-2">{errorText('UNKNOWN')}</p>
        <Button onClick={() => window.location.reload()}>{t('common.retry')}</Button>
      </div>
    );
  }
}

function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <div
      role="status"
      className="anim-rise fixed inset-x-0 z-30 mx-auto flex w-full max-w-[560px] items-center gap-2 bg-warn-soft px-4 py-2 text-[13px] font-bold text-warn"
      style={{ top: 'var(--safe-top)' }}
    >
      <WifiOff size={16} className="shrink-0" aria-hidden />
      {t('status.offline')}
    </div>
  );
}

function BottomNav({ pathname }: { pathname: string }) {
  return (
    <nav
      aria-label={t('app.name')}
      className="fixed inset-x-0 bottom-0 z-20 mx-auto w-full max-w-[560px] border-t border-line bg-surface"
      style={{ paddingBottom: 'var(--safe-bottom)' }}
    >
      <ul className="flex">
        {NAV_ITEMS.map((item) => {
          const active = pathname === item.path;
          const Icon = item.icon;
          return (
            <li key={item.path} className="flex-1">
              <button
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  if (!active) navigate(item.path);
                }}
                className={cx(
                  'press flex min-h-14 w-full flex-col items-center justify-center gap-0.5 text-[11px] font-bold',
                  active ? 'text-accent-ink' : 'text-ink-3',
                )}
              >
                <Icon size={22} strokeWidth={active ? 2.4 : 2} aria-hidden />
                {t(item.label)}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function resolvePage(pathname: string): { page: ReactNode; root: boolean } {
  if (pathname === '/') return { page: <Home />, root: true };
  if (pathname === '/friends') return { page: <FriendsPage />, root: true };
  if (pathname === '/settings') return { page: <SettingsPage />, root: true };

  const trip = matchPath('/trips/:id', pathname);
  if (trip) return { page: <TripPage key={trip.id} tripId={trip.id!} />, root: false };
  const friendInvite = matchPath('/invite/friend/:token', pathname);
  if (friendInvite) return { page: <FriendInvitePage token={friendInvite.token!} />, root: false };
  const tripInvite = matchPath('/invite/trip/:token', pathname);
  if (tripInvite) return { page: <TripInvitePage token={tripInvite.token!} />, root: false };

  return { page: <Home />, root: true };
}

function Shell() {
  const pathname = usePathname();
  const { page, root } = resolvePage(pathname);
  useBackHandler(!root, goBack);
  useGlobalSync(root);

  return (
    <>
      <OfflineBanner />
      <main
        className="mx-auto w-full max-w-[560px] px-4"
        style={{
          paddingTop: 'calc(var(--safe-top) + 16px)',
          paddingBottom: root ? 'calc(var(--safe-bottom) + 80px)' : 'calc(var(--safe-bottom) + 96px)',
        }}
      >
        <Suspense fallback={<Spinner />}>{page}</Suspense>
      </main>
      {root && <BottomNav pathname={pathname} />}
      <ToastHost />
    </>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <Shell />
      </AuthProvider>
    </ErrorBoundary>
  );
}
