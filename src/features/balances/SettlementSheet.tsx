import { useRef, useState } from 'react';
import { CURRENCIES, localDateString, minorToInput, parseAmountToMinor } from '../../../shared/finance';
import type { Trip, TripMember } from '../../../shared/types';
import { Avatar, Button, Chip, cx, Field, inputClass, Notice, Sheet, TextInput, describeError, toast } from '../../components/ui';
import { t } from '../../lib/i18n';
import { activeMembers, memberName } from '../../lib/members';
import { api, newIdempotencyKey } from '../../services/api';
import { invalidate } from '../../services/queryStore';
import { useMe } from '../auth/AuthProvider';

export interface SettlementDraft {
  senderId?: string;
  receiverId?: string;
  amountMinor?: number;
}

function PersonPicker({
  label,
  members,
  value,
  onChange,
}: {
  label: string;
  members: TripMember[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <div>
      <p className="mb-1.5 text-[13px] font-bold text-ink-2">{label}</p>
      <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
        {members.map((member) => (
          <Chip key={member.id} selected={value === member.id} onClick={() => onChange(member.id)}>
            <Avatar name={member.displayName} url={member.avatarUrl} size={24} />
            {member.displayName}
          </Chip>
        ))}
      </div>
    </div>
  );
}

export function SettlementSheet({
  trip,
  members,
  draft,
  onClose,
}: {
  trip: Trip;
  members: TripMember[];
  draft: SettlementDraft;
  onClose: () => void;
}) {
  const me = useMe();
  const active = activeMembers(members);
  const fallbackReceiver = active.find((member) => member.id !== me.id)?.id ?? '';
  const [senderId, setSenderId] = useState(draft.senderId ?? me.id);
  const [receiverId, setReceiverId] = useState(draft.receiverId ?? fallbackReceiver);
  const [amount, setAmount] = useState(
    draft.amountMinor ? minorToInput(draft.amountMinor, trip.currency).replace(/\.00$/, '') : '',
  );
  const [date, setDate] = useState(localDateString());
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const idempotencyKey = useRef(newIdempotencyKey());

  const amountMinor = parseAmountToMinor(amount, trip.currency);
  const amountValid = amountMinor !== null && amountMinor > 0;
  const samePerson = senderId === receiverId;

  const submit = async () => {
    setAttempted(true);
    if (!amountValid || samePerson || !date) return;
    setSaving(true);
    setFailure(null);
    try {
      await api(`/trips/${trip.id}/settlements`, {
        method: 'POST',
        idempotencyKey: idempotencyKey.current,
        body: { senderId, receiverId, amountMinor, settlementDate: date },
      });
      await invalidate(`/trips/${trip.id}`);
      toast(t('settlement.created'));
      onClose();
    } catch (error) {
      setFailure(describeError(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      title={t('settlement.title')}
      onClose={onClose}
      footer={
        <Button className="w-full" loading={saving} onClick={() => void submit()}>
          {saving ? t('common.saving') : t('settlement.submit')}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {failure && <Notice tone="danger">{failure}</Notice>}
        <PersonPicker label={t('settlement.sender')} members={active} value={senderId} onChange={setSenderId} />
        <PersonPicker label={t('settlement.receiver')} members={active} value={receiverId} onChange={setReceiverId} />
        {samePerson && <p className="text-[13px] text-danger">{t('settlement.errorSame')}</p>}
        <Field label={t('settlement.amount')} error={attempted && !amountValid ? t('expense.errorAmount') : null}>
          {(id) => (
            <div className="relative">
              <input
                id={id}
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                className={cx(inputClass, 'tabular pr-14 font-bold')}
              />
              <span className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 font-bold text-ink-3">
                {CURRENCIES[trip.currency].symbol}
              </span>
            </div>
          )}
        </Field>
        <Field label={t('settlement.date')}>
          {(id) => <TextInput id={id} type="date" value={date} onChange={(event) => setDate(event.target.value)} />}
        </Field>
        {!samePerson && (
          <Notice>
            {receiverId === me.id
              ? t('settlement.hintAuto')
              : t('settlement.hintPending', { name: memberName(members, receiverId, t('common.unknownUser')) })}{' '}
            {t('settlement.note')}
          </Notice>
        )}
      </div>
    </Sheet>
  );
}
