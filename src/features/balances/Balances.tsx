import { useState } from 'react';
import { ArrowRight, CircleCheck } from 'lucide-react';
import { formatMoney } from '../../../shared/finance';
import type { Settlement, Trip, TripMember, TripSummary } from '../../../shared/types';
import { Avatar, Button, Card, ConfirmDialog, cx, Notice, SectionTitle, toast, toastError } from '../../components/ui';
import { formatShortDate } from '../../lib/format';
import { t } from '../../lib/i18n';
import { memberName } from '../../lib/members';
import { api } from '../../services/api';
import { invalidate } from '../../services/queryStore';
import { useMe } from '../auth/AuthProvider';
import { SettlementSheet, type SettlementDraft } from './SettlementSheet';

function useSettlementCancel(trip: Trip) {
  const [cancelling, setCancelling] = useState<Settlement | null>(null);
  const [busy, setBusy] = useState(false);

  const cancel = async () => {
    if (!cancelling) return;
    setBusy(true);
    try {
      await api(`/trips/${trip.id}/settlements/${cancelling.id}`, { method: 'DELETE' });
      await invalidate(`/trips/${trip.id}`);
      toast(t('balance.cancelled'));
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
      setCancelling(null);
    }
  };

  const dialog = cancelling && (
    <ConfirmDialog
      title={t('balance.cancelConfirmTitle')}
      text={t('balance.cancelConfirmText')}
      confirmLabel={t('balance.cancel')}
      danger
      loading={busy}
      onConfirm={() => void cancel()}
      onCancel={() => setCancelling(null)}
    />
  );
  return { setCancelling, cancelBusy: busy, cancelDialog: dialog };
}

function Route({ from, to, amount }: { from: string; to: string; amount: string }) {
  return (
    <div className="flex items-center gap-2 text-[15px]">
      <span className="min-w-0 truncate font-bold">{from}</span>
      <ArrowRight size={16} className="shrink-0 text-ink-3" aria-label="→" />
      <span className="min-w-0 truncate font-bold">{to}</span>
      <span className="tabular ml-auto shrink-0 text-[17px] font-bold">{amount}</span>
    </div>
  );
}

/** Главное в поездке: кто кому должен и что ждёт вашего ответа. */
export function DebtsSection({ trip, members, summary }: { trip: Trip; members: TripMember[]; summary: TripSummary }) {
  const me = useMe();
  const [draft, setDraft] = useState<SettlementDraft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { setCancelling, cancelBusy, cancelDialog } = useSettlementCancel(trip);

  const money = (minor: number) => formatMoney(minor, trip.currency);
  const name = (id: string) => (id === me.id ? t('balance.you') : memberName(members, id, t('common.formerMember')));
  const pending = summary.settlements.filter((item) => item.status === 'pending');
  const mineFirst = [...summary.transfers].sort(
    (a, b) => Number([b.fromUserId, b.toUserId].includes(me.id)) - Number([a.fromUserId, a.toUserId].includes(me.id)),
  );

  const act = async (settlement: Settlement, action: 'confirm' | 'reject', message: string) => {
    setBusy(settlement.id);
    try {
      await api(`/trips/${trip.id}/settlements/${settlement.id}/${action}`, { method: 'POST' });
      await invalidate(`/trips/${trip.id}`);
      toast(message);
    } catch (error) {
      toastError(error);
      void invalidate(`/trips/${trip.id}`);
    } finally {
      setBusy(null);
    }
  };

  const settledLine = summary.totalSpentMinor > 0 && mineFirst.length === 0 && pending.length === 0;
  const multipleMembers = members.filter((member) => member.leftAt === null).length > 1;

  return (
    <>
      {!summary.consistent && <Notice tone="danger">{t('balance.integrity')}</Notice>}

      {settledLine && multipleMembers && (
        <Card className="flex items-center gap-2.5 text-sm font-bold">
          <CircleCheck size={18} className="shrink-0 text-ok" aria-hidden />
          {t('balance.allSettled')}
        </Card>
      )}

      {pending.length > 0 && (
        <div>
          <SectionTitle>{t('balance.pending')}</SectionTitle>
          <Card className="flex flex-col gap-4">
            {pending.map((item) => (
              <div key={item.id}>
                <Route from={name(item.senderId)} to={name(item.receiverId)} amount={money(item.amountMinor)} />
                {item.receiverId === me.id ? (
                  <div className="mt-2 flex gap-2">
                    <Button size="sm" className="flex-1" loading={busy === item.id} onClick={() => void act(item, 'confirm', t('balance.confirmed'))}>
                      {t('balance.confirm')}
                    </Button>
                    <Button size="sm" variant="secondary" disabled={busy === item.id} onClick={() => void act(item, 'reject', t('balance.rejected'))}>
                      {t('balance.reject')}
                    </Button>
                  </div>
                ) : (
                  <div className="mt-1 flex items-center justify-between gap-3">
                    <p className="min-w-0 text-[13px] text-ink-2">{t('balance.waiting', { name: name(item.receiverId) })}</p>
                    {[item.senderId, item.createdBy].includes(me.id) && (
                      <Button size="sm" variant="ghost" disabled={cancelBusy} onClick={() => setCancelling(item)}>
                        {t('balance.cancel')}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </Card>
        </div>
      )}

      {mineFirst.length > 0 && (
        <div>
          <SectionTitle>{t('balance.debts')}</SectionTitle>
          <Card className="flex flex-col gap-4">
            {mineFirst.map((transfer) => (
              <div key={`${transfer.fromUserId}-${transfer.toUserId}`} className="anim-rise">
                <Route from={name(transfer.fromUserId)} to={name(transfer.toUserId)} amount={money(transfer.amountMinor)} />
                {/* Пока перевод ждёт ответа, вторая кнопка привела бы к записи дубля. */}
                {[transfer.fromUserId, transfer.toUserId].includes(me.id) &&
                  !pending.some((item) => item.senderId === transfer.fromUserId && item.receiverId === transfer.toUserId) && (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="mt-2 w-full"
                      onClick={() => setDraft({ senderId: transfer.fromUserId, receiverId: transfer.toUserId, amountMinor: transfer.amountMinor })}
                    >
                      {t('balance.markTransfer')}
                    </Button>
                  )}
              </div>
            ))}
          </Card>
        </div>
      )}

      {draft && <SettlementSheet trip={trip} members={members} draft={draft} onClose={() => setDraft(null)} />}
      {cancelDialog}
    </>
  );
}

/** Расчёты по каждому участнику и история переводов. */
export function BalanceDetails({ trip, members, summary }: { trip: Trip; members: TripMember[]; summary: TripSummary }) {
  const me = useMe();
  const [draft, setDraft] = useState<SettlementDraft | null>(null);
  const { setCancelling, cancelBusy, cancelDialog } = useSettlementCancel(trip);

  const money = (minor: number) => formatMoney(minor, trip.currency);
  const name = (id: string) => memberName(members, id, t('common.formerMember'));
  const person = (id: string) => members.find((member) => member.id === id);
  const confirmed = summary.settlements.filter((item) => item.status === 'confirmed');
  const multipleMembers = members.filter((member) => member.leftAt === null).length > 1;
  const rows = summary.balances.filter(
    (row) => person(row.userId)?.leftAt === null || row.paidMinor > 0 || row.owedMinor > 0 || row.balanceMinor !== 0,
  );

  return (
    <>
      <div>
        <SectionTitle>{t('balance.members')}</SectionTitle>
        <Card className="flex flex-col gap-3">
          {rows.map((row) => {
            const displayName = name(row.userId);
            return (
              <div key={row.userId} className="flex items-center gap-3">
                <Avatar name={displayName} url={person(row.userId)?.avatarUrl ?? null} size={36} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-bold">
                    {displayName}
                    {row.userId === me.id && <span className="font-normal text-ink-3"> ({t('common.you')})</span>}
                  </div>
                  <div className="tabular text-[13px] text-ink-2">
                    {t('balance.paid')} {money(row.paidMinor)} · {t('balance.share')} {money(row.owedMinor)}
                  </div>
                  {(row.sentMinor > 0 || row.receivedMinor > 0) && (
                    <div className="tabular text-[13px] text-ink-2">
                      {row.sentMinor > 0 && `${t('balance.sent')} ${money(row.sentMinor)}`}
                      {row.sentMinor > 0 && row.receivedMinor > 0 && ' · '}
                      {row.receivedMinor > 0 && `${t('balance.received')} ${money(row.receivedMinor)}`}
                    </div>
                  )}
                </div>
                <div
                  className={cx(
                    'tabular shrink-0 text-right text-sm font-bold',
                    row.balanceMinor > 0 ? 'text-ok' : row.balanceMinor < 0 ? 'text-danger' : 'text-ink-2',
                  )}
                >
                  {row.balanceMinor > 0
                    ? t('balance.toReceive', { amount: money(row.balanceMinor) })
                    : row.balanceMinor < 0
                      ? t('balance.toPay', { amount: money(-row.balanceMinor) })
                      : t('balance.settled')}
                </div>
              </div>
            );
          })}
        </Card>
      </div>

      {confirmed.length > 0 && (
        <div>
          <SectionTitle>{t('balance.history')}</SectionTitle>
          <Card className="py-1.5">
            <ul className="divide-y divide-line">
              {confirmed.map((item) => (
                <li key={item.id} className="flex items-center gap-2 py-2.5 text-sm">
                  <CircleCheck size={16} className="shrink-0 text-ok" aria-label={t('balance.confirmed')} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate">
                      {name(item.senderId)} → {name(item.receiverId)}
                    </div>
                    <div className="text-[13px] text-ink-3">{formatShortDate(item.settlementDate)}</div>
                  </div>
                  <span className="tabular font-bold">{money(item.amountMinor)}</span>
                  {item.receiverId === me.id && (
                    <Button size="sm" variant="ghost" disabled={cancelBusy} onClick={() => setCancelling(item)}>
                      {t('balance.cancel')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      {multipleMembers && (
        <Button variant="secondary" onClick={() => setDraft({})}>
          {t('balance.markOther')}
        </Button>
      )}

      {draft && <SettlementSheet trip={trip} members={members} draft={draft} onClose={() => setDraft(null)} />}
      {cancelDialog}
    </>
  );
}
