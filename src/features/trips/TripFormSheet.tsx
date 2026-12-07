import { useRef, useState } from 'react';
import { CURRENCY_CODES, localDateString, minorToInput, parseAmountToMinor, type CurrencyCode } from '../../../shared/finance';
import type { FriendsResponse, Trip } from '../../../shared/types';
import { Avatar, Button, Chip, Disclosure, Field, Notice, Segmented, Sheet, TextInput, describeError, toast } from '../../components/ui';
import { t } from '../../lib/i18n';
import { navigate } from '../../lib/router';
import { api, ApiError, newIdempotencyKey } from '../../services/api';
import { invalidate, useQuery } from '../../services/queryStore';

export function TripFormSheet({ trip, onClose }: { trip?: Trip; onClose: () => void }) {
  const editing = Boolean(trip);
  const today = localDateString();
  const [title, setTitle] = useState(trip?.title ?? '');
  const [destination, setDestination] = useState(trip?.destination ?? '');
  const [startDate, setStartDate] = useState(trip?.startDate ?? today);
  const [endDate, setEndDate] = useState(trip?.endDate ?? today);
  const [currency, setCurrency] = useState<CurrencyCode>(trip?.currency ?? 'EUR');
  const [budget, setBudget] = useState(trip?.budgetMinor != null ? minorToInput(trip.budgetMinor, trip.currency).replace(/\.00$/, '') : '');
  const [friendIds, setFriendIds] = useState<string[]>([]);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const idempotencyKey = useRef(newIdempotencyKey());

  const friends = useQuery<FriendsResponse>(editing ? null : '/friends');

  const budgetMinor = budget.trim() === '' ? null : parseAmountToMinor(budget, currency);
  const budgetInvalid = budget.trim() !== '' && budgetMinor === null;
  const datesInvalid = !startDate || !endDate || startDate > endDate;
  const errors = {
    title: title.trim() ? null : t('tripForm.errorName'),
    dates: datesInvalid ? t('tripForm.errorDates') : null,
    budget: budgetInvalid ? t('tripForm.errorBudget') : null,
  };

  const submit = async () => {
    setAttempted(true);
    if (Object.values(errors).some(Boolean)) return;
    setSaving(true);
    setFailure(null);
    try {
      if (trip) {
        await api(`/trips/${trip.id}`, {
          method: 'PATCH',
          body: {
            version: trip.version,
            title: title.trim(),
            destination: destination.trim(),
            startDate,
            endDate,
            budgetMinor,
          },
        });
        await invalidate('/trips');
        toast(t('tripForm.saved'));
        onClose();
      } else {
        const { trip: created } = await api<{ trip: Trip }>('/trips', {
          method: 'POST',
          idempotencyKey: idempotencyKey.current,
          body: {
            title: title.trim(),
            destination: destination.trim(),
            startDate,
            endDate,
            currency,
            budgetMinor,
            memberIds: friendIds,
          },
        });
        await invalidate('/trips');
        toast(t('tripForm.created'));
        onClose();
        navigate(`/trips/${created.id}`);
      }
    } catch (error) {
      setFailure(describeError(error));
      if (error instanceof ApiError && error.status === 409) void invalidate('/trips');
    } finally {
      setSaving(false);
    }
  };

  const friendList = friends.data?.friends ?? [];

  return (
    <Sheet
      title={t(editing ? 'tripForm.editTitle' : 'tripForm.createTitle')}
      onClose={onClose}
      footer={
        <Button className="w-full" loading={saving} onClick={() => void submit()}>
          {saving ? t('common.saving') : t(editing ? 'common.save' : 'tripForm.create')}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {failure && <Notice tone="danger">{failure}</Notice>}
        <Field label={t('tripForm.name')} error={attempted ? errors.title : null}>
          {(id) => (
            <TextInput id={id} value={title} maxLength={80} placeholder={t('tripForm.namePlaceholder')} onChange={(e) => setTitle(e.target.value)} />
          )}
        </Field>
        <div>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('tripForm.start')}>
              {(id) => <TextInput id={id} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />}
            </Field>
            <Field label={t('tripForm.end')}>
              {(id) => <TextInput id={id} type="date" value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} />}
            </Field>
          </div>
          {attempted && errors.dates && (
            <p role="alert" className="mt-1.5 text-[13px] text-danger">
              {errors.dates}
            </p>
          )}
        </div>
        {!editing && (
          <div>
            <p className="mb-1.5 text-[13px] font-bold text-ink-2">{t('tripForm.currency')}</p>
            <Segmented
              label={t('tripForm.currency')}
              value={currency}
              options={CURRENCY_CODES.map((code) => ({ value: code, label: code }))}
              onChange={setCurrency}
            />
          </div>
        )}
        <Disclosure title={t('tripForm.more')} defaultOpen={editing} forceOpen={attempted && Boolean(errors.budget)}>
          <Field label={t('tripForm.destination')}>
            {(id) => (
              <TextInput
                id={id}
                value={destination}
                maxLength={80}
                placeholder={t('tripForm.destinationPlaceholder')}
                onChange={(e) => setDestination(e.target.value)}
              />
            )}
          </Field>
          <Field label={t('tripForm.budget')} error={attempted ? errors.budget : null}>
            {(id) => <TextInput id={id} inputMode="decimal" value={budget} placeholder="1000" onChange={(e) => setBudget(e.target.value)} />}
          </Field>
          {!editing && friendList.length > 0 && (
            <div>
              <p className="mb-1.5 text-[13px] font-bold text-ink-2">{t('tripForm.members')}</p>
              <div className="flex flex-wrap gap-2">
                {friendList.map((friend) => {
                  const selected = friendIds.includes(friend.id);
                  return (
                    <Chip
                      key={friend.id}
                      selected={selected}
                      onClick={() => setFriendIds((ids) => (selected ? ids.filter((id) => id !== friend.id) : [...ids, friend.id]))}
                    >
                      <Avatar name={friend.displayName} url={friend.avatarUrl} size={24} />
                      {friend.displayName}
                    </Chip>
                  );
                })}
              </div>
              <p className="mt-1.5 text-[13px] text-ink-3">{t('tripForm.membersHint')}</p>
            </div>
          )}
        </Disclosure>
      </div>
    </Sheet>
  );
}
