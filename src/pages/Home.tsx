import { useState } from 'react';
import { Luggage, Plus } from 'lucide-react';
import { localDateString, tripPhase } from '../../shared/finance';
import type { PendingTripInvite, TripCard as TripCardData } from '../../shared/types';
import { Avatar, Button, Card, Disclosure, EmptyState, ErrorState, SectionTitle, Spinner, toast, toastError } from '../components/ui';
import { TripCard } from '../features/trips/TripCard';
import { TripFormSheet } from '../features/trips/TripFormSheet';
import { formatDateRange } from '../lib/format';
import { t } from '../lib/i18n';
import { navigate } from '../lib/router';
import { api } from '../services/api';
import { invalidate, useQuery } from '../services/queryStore';

function InviteCard({ invite }: { invite: PendingTripInvite }) {
  const [busy, setBusy] = useState<'join' | 'decline' | null>(null);

  const accept = async () => {
    setBusy('join');
    try {
      const { tripId } = await api<{ tripId: string }>(`/trip-invites/${invite.id}/accept`, { method: 'POST' });
      await invalidate('/trip-invites', '/trips');
      toast(t('invite.joined'));
      navigate(`/trips/${tripId}`);
    } catch (error) {
      toastError(error);
      void invalidate('/trip-invites');
    } finally {
      setBusy(null);
    }
  };

  const decline = async () => {
    setBusy('decline');
    try {
      await api(`/trip-invites/${invite.id}/decline`, { method: 'POST' });
      await invalidate('/trip-invites');
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="anim-rise">
      <h3 className="font-bold">{invite.title}</h3>
      <p className="mt-0.5 text-sm text-ink-2">
        {[invite.destination, formatDateRange(invite.startDate, invite.endDate)].filter(Boolean).join(' · ')}
      </p>
      <p className="mt-2 flex items-center gap-2 text-sm text-ink-2">
        <Avatar name={invite.inviter.displayName} url={invite.inviter.avatarUrl} size={24} />
        {t('home.invitedBy', { name: invite.inviter.displayName })}
      </p>
      <div className="mt-3 flex gap-2">
        <Button className="flex-1" loading={busy === 'join'} disabled={busy !== null} onClick={() => void accept()}>
          {t('home.join')}
        </Button>
        <Button variant="secondary" loading={busy === 'decline'} disabled={busy !== null} onClick={() => void decline()}>
          {t('home.decline')}
        </Button>
      </div>
    </Card>
  );
}

export function Home() {
  const trips = useQuery<{ trips: TripCardData[] }>('/trips');
  const invites = useQuery<{ invites: PendingTripInvite[] }>('/trip-invites/pending');
  const [creating, setCreating] = useState(false);

  const list = trips.data?.trips ?? [];
  const today = localDateString();
  const byPhase = (...phases: string[]) => list.filter((trip) => phases.includes(tripPhase(trip, today)));
  const current = [...byPhase('active'), ...byPhase('upcoming')];
  const past = byPhase('finished', 'archived');
  const pending = invites.data?.invites ?? [];

  return (
    <div className="anim-fade flex flex-col gap-6">
      <header className="flex items-center justify-between gap-3">
        <h1 className="text-[22px] font-bold">{t('trips.title')}</h1>
        {list.length > 0 && (
          <Button size="sm" icon={Plus} onClick={() => setCreating(true)}>
            {t('trips.createShort')}
          </Button>
        )}
      </header>

      {pending.length > 0 && (
        <div>
          <SectionTitle>{t('home.invites')}</SectionTitle>
          <div className="flex flex-col gap-3">
            {pending.map((invite) => (
              <InviteCard key={invite.id} invite={invite} />
            ))}
          </div>
        </div>
      )}

      {trips.error && !trips.data ? (
        <ErrorState error={trips.error} onRetry={() => void trips.refetch()} />
      ) : !trips.data ? (
        <Spinner />
      ) : list.length === 0 ? (
        <EmptyState
          icon={Luggage}
          title={t('home.emptyTitle')}
          text={t('home.emptyText')}
          action={
            <Button className="w-full" icon={Plus} onClick={() => setCreating(true)}>
              {t('trips.create')}
            </Button>
          }
        />
      ) : (
        <>
          {current.length > 0 && (
            <div className="flex flex-col gap-3">
              {current.map((trip) => (
                <TripCard key={trip.id} trip={trip} />
              ))}
            </div>
          )}
          {past.length > 0 && (
            <Disclosure title={t('home.past')} value={String(past.length)} defaultOpen={current.length === 0}>
              {past.map((trip) => (
                <TripCard key={trip.id} trip={trip} />
              ))}
            </Disclosure>
          )}
        </>
      )}

      {creating && <TripFormSheet onClose={() => setCreating(false)} />}
    </div>
  );
}
