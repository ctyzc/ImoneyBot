import { useState } from 'react';
import { CalendarDays, Clock, MapPin } from 'lucide-react';
import type { FriendInvitePreview, TripInvitePreview } from '../../shared/types';
import { Avatar, Button, Card, EmptyState, ErrorState, Notice, Spinner, toast, toastError } from '../components/ui';
import { formatDateRange } from '../lib/format';
import { t } from '../lib/i18n';
import { navigate } from '../lib/router';
import { api, ApiError } from '../services/api';
import { invalidate, useQuery } from '../services/queryStore';

function InviteFailure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (error instanceof ApiError && error.status === 410) {
    return (
      <EmptyState
        icon={Clock}
        title={t('invite.expiredTitle')}
        text={t('invite.expiredText')}
        action={
          <Button variant="secondary" className="w-full" onClick={() => navigate('/', { replace: true })}>
            {t('trip.toHome')}
          </Button>
        }
      />
    );
  }
  return <ErrorState error={error} onRetry={onRetry} />;
}

export function FriendInvitePage({ token }: { token: string }) {
  const preview = useQuery<FriendInvitePreview>(`/friend-invites/${encodeURIComponent(token)}`);
  const [busy, setBusy] = useState(false);

  const accept = async () => {
    setBusy(true);
    try {
      await api(`/friend-invites/${encodeURIComponent(token)}/accept`, { method: 'POST' });
      await invalidate('/friends');
      toast(t('friends.accepted'));
      navigate('/friends', { replace: true });
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  if (preview.error && !preview.data) return <InviteFailure error={preview.error} onRetry={() => void preview.refetch()} />;
  if (!preview.data) return <Spinner />;
  const { inviter, alreadyFriends, isOwnInvite } = preview.data;

  return (
    <div className="anim-fade flex flex-col gap-4">
      <h1 className="text-[22px] font-bold">{t('invite.friendTitle')}</h1>
      <Card className="flex flex-col items-center gap-3 py-6 text-center">
        <Avatar name={inviter.displayName} url={inviter.avatarUrl} size={72} />
        <div>
          <p className="text-lg font-bold">{inviter.displayName}</p>
          {inviter.username && <p className="text-sm text-ink-2">@{inviter.username}</p>}
        </div>
        <p className="text-sm text-ink-2">{t('invite.friendText', { name: inviter.displayName })}</p>
      </Card>
      {isOwnInvite ? (
        <Notice>{t('invite.ownFriendLink')}</Notice>
      ) : alreadyFriends ? (
        <>
          <Notice tone="ok">{t('invite.alreadyFriends')}</Notice>
          <Button variant="secondary" onClick={() => navigate('/friends', { replace: true })}>
            {t('nav.friends')}
          </Button>
        </>
      ) : (
        <>
          <Button loading={busy} onClick={() => void accept()}>
            {t('invite.friendAccept')}
          </Button>
          <p className="px-1 text-center text-[13px] text-ink-3">{t('invite.friendNote')}</p>
        </>
      )}
    </div>
  );
}

export function TripInvitePage({ token }: { token: string }) {
  const preview = useQuery<TripInvitePreview>(`/invites/${encodeURIComponent(token)}`);
  const [busy, setBusy] = useState(false);

  const accept = async () => {
    setBusy(true);
    try {
      const { tripId } = await api<{ tripId: string }>(`/invites/${encodeURIComponent(token)}/accept`, { method: 'POST' });
      await invalidate('/trips');
      toast(t('invite.joined'));
      navigate(`/trips/${tripId}`, { replace: true });
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  if (preview.error && !preview.data) return <InviteFailure error={preview.error} onRetry={() => void preview.refetch()} />;
  if (!preview.data) return <Spinner />;
  const invite = preview.data;

  return (
    <div className="anim-fade flex flex-col gap-4">
      <h1 className="text-[22px] font-bold">{t('invite.tripTitle')}</h1>
      <Card>
        <h2 className="text-xl font-bold">{invite.title}</h2>
        {invite.destination && (
          <p className="mt-2 flex items-center gap-1.5 text-sm text-ink-2">
            <MapPin size={14} aria-hidden />
            {invite.destination}
          </p>
        )}
        <p className="mt-0.5 flex items-center gap-1.5 text-sm text-ink-2">
          <CalendarDays size={14} aria-hidden />
          {formatDateRange(invite.startDate, invite.endDate)}
        </p>
        <p className="mt-4 flex items-center gap-2 text-sm">
          <Avatar name={invite.inviter.displayName} url={invite.inviter.avatarUrl} size={28} />
          {t('invite.tripInvitedBy', { name: invite.inviter.displayName })}
        </p>
        <h3 className="mt-4 mb-2 text-[13px] font-bold text-ink-2">{t('invite.tripMembers')}</h3>
        <ul className="flex flex-col gap-2">
          {invite.members.map((member) => (
            <li key={member.id} className="flex items-center gap-2 text-sm">
              <Avatar name={member.displayName} url={member.avatarUrl} size={28} />
              {member.displayName}
            </li>
          ))}
        </ul>
      </Card>
      {invite.alreadyMember && invite.tripId ? (
        <>
          <Notice tone="ok">{t('invite.alreadyMember')}</Notice>
          <Button onClick={() => navigate(`/trips/${invite.tripId}`, { replace: true })}>{t('invite.openTrip')}</Button>
        </>
      ) : (
        <>
          <Button loading={busy} onClick={() => void accept()}>
            {t('invite.tripJoin')}
          </Button>
          <p className="px-1 text-center text-[13px] text-ink-3">{t('invite.tripNote')}</p>
        </>
      )}
    </div>
  );
}
