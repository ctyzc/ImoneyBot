import { useState } from 'react';
import { Archive, ArchiveRestore, CircleCheck, Download, History, Link2, LogOut, Pencil, RotateCcw, Trash2, UserPlus } from 'lucide-react';
import { formatMoney, localDateString, tripPhase } from '../../../shared/finance';
import type { ActivityEntry, ActivityPage, FriendsResponse, InviteLink, Trip, TripMember } from '../../../shared/types';
import {
  Avatar,
  Button,
  Card,
  ConfirmDialog,
  Disclosure,
  ErrorState,
  SectionTitle,
  Sheet,
  Spinner,
  TextInput,
  toast,
  toastError,
} from '../../components/ui';
import { LinkSheet } from '../friends/LinkSheet';
import { useMe } from '../auth/AuthProvider';
import { formatDateRange, formatTimestamp } from '../../lib/format';
import { t, type TextKey } from '../../lib/i18n';
import { memberName } from '../../lib/members';
import { navigate } from '../../lib/router';
import { downloadFile } from '../../lib/telegram';
import { api } from '../../services/api';
import { invalidate, useQuery } from '../../services/queryStore';

const ACTIVITY_LABELS: Record<string, TextKey> = {
  'trip.created': 'activity.trip.created',
  'trip.updated': 'activity.trip.updated',
  'trip.deleted': 'activity.trip.deleted',
  'member.joined': 'activity.member.joined',
  'member.left': 'activity.member.left',
  'member.invited': 'activity.member.invited',
  'expense.created': 'activity.expense.created',
  'expense.updated': 'activity.expense.updated',
  'expense.deleted': 'activity.expense.deleted',
  'expense.restored': 'activity.expense.restored',
  'settlement.created': 'activity.settlement.created',
  'settlement.confirmed': 'activity.settlement.confirmed',
  'settlement.rejected': 'activity.settlement.rejected',
  'settlement.cancelled': 'activity.settlement.cancelled',
};

const FIELD_LABELS: Record<string, TextKey> = {
  title: 'activity.field.title',
  destination: 'activity.field.destination',
  startDate: 'activity.field.startDate',
  endDate: 'activity.field.endDate',
  budgetMinor: 'activity.field.budgetMinor',
  status: 'activity.field.status',
};

function activityDetail(entry: ActivityEntry, trip: Trip, members: TripMember[]): string | null {
  const details = entry.details;
  if (!details) return null;
  const money = (value: unknown) => (typeof value === 'number' ? formatMoney(value, trip.currency) : '');
  if (entry.entityType === 'expense') {
    const before = details.before as { amountMinor?: number } | undefined;
    const amount = money(details.amountMinor);
    const change = before && before.amountMinor !== details.amountMinor ? `${money(before.amountMinor)} → ${amount}` : amount;
    return `${String(details.title ?? '')} — ${change}`;
  }
  if (entry.entityType === 'settlement') {
    const name = (id: unknown) => memberName(members, String(id), t('common.formerMember'));
    return `${name(details.senderId)} → ${name(details.receiverId)}: ${money(details.amountMinor)}`;
  }
  if (entry.action === 'trip.updated' && details.changes) {
    return Object.keys(details.changes as object)
      .map((field) => (FIELD_LABELS[field] ? t(FIELD_LABELS[field]) : field))
      .join(', ');
  }
  return null;
}

function ActivitySection({ trip, members }: { trip: Trip; members: TripMember[] }) {
  const first = useQuery<ActivityPage>(`/trips/${trip.id}/activity?limit=10`);
  const [extra, setExtra] = useState<ActivityEntry[]>([]);
  const [offset, setOffset] = useState<number | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  const next = offset === undefined ? first.data?.nextOffset : offset;

  const loadMore = async () => {
    if (next == null) return;
    setLoading(true);
    try {
      const page = await api<ActivityPage>(`/trips/${trip.id}/activity?limit=20&offset=${next}`);
      setExtra((items) => [...items, ...page.items]);
      setOffset(page.nextOffset);
    } catch (error) {
      toastError(error);
    } finally {
      setLoading(false);
    }
  };

  const seen = new Set(first.data?.items.map((item) => item.id));
  const items = [...(first.data?.items ?? []), ...extra.filter((item) => !seen.has(item.id))];

  return (
    <div>
      {first.error && !first.data ? (
        <ErrorState error={first.error} onRetry={() => void first.refetch()} />
      ) : !first.data ? (
        <Spinner />
      ) : items.length === 0 ? (
        <p className="py-3 text-sm text-ink-2">{t('info.activityEmpty')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {items.map((entry) => {
            const detail = activityDetail(entry, trip, members);
            const label = ACTIVITY_LABELS[entry.action];
            return (
              <li key={entry.id} className="flex items-start gap-2.5 py-2.5">
                <History size={15} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
                <div className="min-w-0 flex-1 text-sm">
                  <p>
                    <b>{entry.actor.displayName}</b> {label ? t(label) : entry.action}
                  </p>
                  {detail && <p className="tabular break-words text-[13px] text-ink-2">{detail}</p>}
                  <p className="text-xs text-ink-3">{formatTimestamp(entry.createdAt)}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {next != null && (
        <Button variant="ghost" className="w-full" loading={loading} onClick={() => void loadMore()}>
          {t('common.more')}
        </Button>
      )}
    </div>
  );
}

function FriendPicker({ trip, members, onClose }: { trip: Trip; members: TripMember[]; onClose: () => void }) {
  const friends = useQuery<FriendsResponse>('/friends');
  const [invited, setInvited] = useState<string[]>([]);
  const activeIds = new Set(members.filter((member) => member.leftAt === null).map((member) => member.id));
  const candidates = (friends.data?.friends ?? []).filter((friend) => !activeIds.has(friend.id));

  const invite = async (userId: string) => {
    try {
      await api(`/trips/${trip.id}/invites`, { method: 'POST', body: { userId } });
      setInvited((ids) => [...ids, userId]);
      toast(t('info.invited'));
    } catch (error) {
      toastError(error);
    }
  };

  return (
    <Sheet title={t('info.friendPickerTitle')} onClose={onClose}>
      <div className="pb-[calc(8px+var(--safe-bottom))]">
        {friends.error && !friends.data ? (
          <ErrorState error={friends.error} onRetry={() => void friends.refetch()} />
        ) : !friends.data ? (
          <Spinner />
        ) : candidates.length === 0 ? (
          <p className="py-4 text-sm text-ink-2">{t('info.friendPickerEmpty')}</p>
        ) : (
          <ul>
            {candidates.map((friend) => (
              <li key={friend.id} className="flex items-center gap-3 py-2">
                <Avatar name={friend.displayName} url={friend.avatarUrl} />
                <span className="min-w-0 flex-1 truncate font-bold">{friend.displayName}</span>
                {invited.includes(friend.id) ? (
                  <CircleCheck size={20} className="text-ok" aria-label={t('info.invited')} />
                ) : (
                  <Button size="sm" onClick={() => void invite(friend.id)}>
                    {t('info.invite')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  );
}

type Dialog = 'leave' | 'delete' | null;

export function InfoTab({ trip, members, onEdit }: { trip: Trip; members: TripMember[]; onEdit: () => void }) {
  const me = useMe();
  const [link, setLink] = useState<InviteLink | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [confirmTitle, setConfirmTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);

  const phase = tripPhase(trip, localDateString());
  const current = members.filter((member) => member.leftAt === null);
  const former = members.filter((member) => member.leftAt !== null);
  const isCreator = trip.creatorId === me.id;

  const createLink = async () => {
    setLinkBusy(true);
    try {
      setLink(await api<InviteLink>(`/trips/${trip.id}/invites`, { method: 'POST', body: {} }));
    } catch (error) {
      toastError(error);
    } finally {
      setLinkBusy(false);
    }
  };

  const setStatus = async (status: Trip['status']) => {
    setBusy(true);
    try {
      await api(`/trips/${trip.id}`, { method: 'PATCH', body: { version: trip.version, status } });
      await invalidate('/trips');
      toast(t('tripForm.saved'));
    } catch (error) {
      toastError(error);
      void invalidate(`/trips/${trip.id}`);
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    setBusy(true);
    try {
      await api(`/trips/${trip.id}/leave`, { method: 'POST' });
      await invalidate('/trips');
      toast(t('info.left'));
      navigate('/', { replace: true });
    } catch (error) {
      toastError(error);
      setDialog(null);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api(`/trips/${trip.id}`, { method: 'DELETE', body: { confirmTitle } });
      await invalidate('/trips');
      toast(t('info.deleted'));
      navigate('/', { replace: true });
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const exportData = async (format: 'csv' | 'json') => {
    setExporting(format);
    try {
      const { url, fileName } = await api<{ url: string; fileName: string }>(`/trips/${trip.id}/export-link?format=${format}`, {
        method: 'POST',
      });
      downloadFile(url, fileName);
    } catch (error) {
      toastError(error);
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div>
        <SectionTitle>{t('info.members')}</SectionTitle>
        <Card>
          <ul className="flex flex-col gap-2.5">
            {current.map((member) => (
              <li key={member.id} className="flex items-center gap-3">
                <Avatar name={member.displayName} url={member.avatarUrl} size={36} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-bold">
                    {member.displayName}
                    {member.id === me.id && <span className="font-normal text-ink-3"> ({t('common.you')})</span>}
                  </div>
                  {member.username && <div className="truncate text-[13px] text-ink-2">@{member.username}</div>}
                </div>
                {member.id === trip.creatorId && <span className="text-xs text-ink-3">{t('info.creator')}</span>}
              </li>
            ))}
            {former.map((member) => (
              <li key={member.id} className="flex items-center gap-3 opacity-60">
                <Avatar name={member.displayName} url={member.avatarUrl} size={36} />
                <div className="min-w-0 flex-1 truncate text-sm">{member.displayName}</div>
                <span className="text-xs text-ink-3">{t('common.formerMember')}</span>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex flex-col gap-2">
            <Button icon={Link2} loading={linkBusy} onClick={() => void createLink()}>
              {t('info.inviteLink')}
            </Button>
            <Button variant="secondary" icon={UserPlus} onClick={() => setPicking(true)}>
              {t('info.inviteFriend')}
            </Button>
          </div>
        </Card>
      </div>

      <div>
        <SectionTitle
          action={
            <button type="button" onClick={onEdit} className="press inline-flex min-h-8 items-center gap-1 text-[13px] font-bold text-accent-ink">
              <Pencil size={14} aria-hidden />
              {t('common.edit')}
            </button>
          }
        >
          {t('info.details')}
        </SectionTitle>
        <Card>
          <dl className="flex flex-col gap-2 text-sm">
            {(
              [
                ['info.destination', trip.destination],
                ['info.dates', formatDateRange(trip.startDate, trip.endDate)],
                ['info.currency', trip.currency],
                ['info.budget', trip.budgetMinor === null ? t('info.noBudget') : formatMoney(trip.budgetMinor, trip.currency)],
              ] as const
            )
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <div key={label} className="flex justify-between gap-4">
                  <dt className="text-ink-2">{t(label)}</dt>
                  <dd className="min-w-0 text-right font-bold break-words">{value}</dd>
                </div>
              ))}
          </dl>
        </Card>
      </div>

      <Card className="flex flex-col gap-1 py-2">
        <Disclosure title={t('info.activity')}>
          <ActivitySection trip={trip} members={members} />
        </Disclosure>
        <Disclosure title={t('info.export')}>
          <p className="text-sm text-ink-2">{t('info.exportHint')}</p>
          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1" icon={Download} loading={exporting === 'csv'} onClick={() => void exportData('csv')}>
              CSV
            </Button>
            <Button variant="secondary" className="flex-1" icon={Download} loading={exporting === 'json'} onClick={() => void exportData('json')}>
              JSON
            </Button>
          </div>
        </Disclosure>
        <Disclosure title={t('info.manage')}>
          {trip.status === 'archived' ? (
            <Button variant="secondary" icon={ArchiveRestore} disabled={busy} onClick={() => void setStatus('open')}>
              {t('info.unarchive')}
            </Button>
          ) : (
            <>
              {trip.status === 'completed' ? (
                <Button variant="secondary" icon={RotateCcw} disabled={busy} onClick={() => void setStatus('open')}>
                  {t('info.reopen')}
                </Button>
              ) : (
                phase !== 'finished' && (
                  <Button variant="secondary" icon={CircleCheck} disabled={busy} onClick={() => void setStatus('completed')}>
                    {t('info.complete')}
                  </Button>
                )
              )}
              <Button variant="secondary" icon={Archive} disabled={busy} onClick={() => void setStatus('archived')}>
                {t('info.archive')}
              </Button>
            </>
          )}
          <Button variant="secondary" icon={LogOut} disabled={busy} onClick={() => setDialog('leave')}>
            {t('info.leave')}
          </Button>
          {isCreator && (
            <Button
              variant="danger"
              icon={Trash2}
              disabled={busy}
              onClick={() => {
                setConfirmTitle('');
                setDialog('delete');
              }}
            >
              {t('info.delete')}
            </Button>
          )}
        </Disclosure>
      </Card>

      {link && (
        <LinkSheet
          title={t('info.linkTitle')}
          url={link.url}
          hint={t('info.linkHint')}
          shareText={t('info.inviteLinkText', { title: trip.title })}
          onClose={() => setLink(null)}
        />
      )}
      {picking && <FriendPicker trip={trip} members={members} onClose={() => setPicking(false)} />}
      {dialog === 'leave' && (
        <ConfirmDialog
          title={t('info.leaveTitle')}
          text={t('info.leaveText')}
          confirmLabel={t('info.leave')}
          danger
          loading={busy}
          onConfirm={() => void leave()}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog === 'delete' && (
        <ConfirmDialog
          title={t('info.deleteTitle')}
          text={t('info.deleteText', { title: trip.title })}
          confirmLabel={t('common.delete')}
          danger
          loading={busy}
          disabled={confirmTitle.trim() !== trip.title}
          onConfirm={() => void remove()}
          onCancel={() => setDialog(null)}
        >
          <TextInput
            aria-label={t('info.deletePlaceholder')}
            placeholder={t('info.deletePlaceholder')}
            value={confirmTitle}
            onChange={(event) => setConfirmTitle(event.target.value)}
          />
        </ConfirmDialog>
      )}
    </div>
  );
}
