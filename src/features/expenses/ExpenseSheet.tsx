import { useEffect, useMemo, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import {
  bpToInput,
  computeSplit,
  CURRENCIES,
  formatMoney,
  localDateString,
  minorToInput,
  parseAmountToMinor,
  parsePercentToBp,
  type SplitInput,
  type SplitMethod,
  type SplitShare,
} from '../../../shared/finance';
import { EXPENSE_CATEGORIES, type Expense, type ExpenseCategory, type Trip, type TripMember } from '../../../shared/types';
import {
  Avatar,
  Button,
  Chip,
  ConfirmDialog,
  cx,
  Disclosure,
  Field,
  inputClass,
  Notice,
  Segmented,
  Sheet,
  TextInput,
  describeError,
  toast,
  toastError,
} from '../../components/ui';
import { useMe } from '../auth/AuthProvider';
import { t } from '../../lib/i18n';
import { activeMembers } from '../../lib/members';
import { api, ApiError, newIdempotencyKey } from '../../services/api';
import { invalidate } from '../../services/queryStore';
import { deleteExpense } from './actions';
import { CATEGORY_ICONS } from './categories';

interface FormState {
  amount: string;
  title: string;
  category: ExpenseCategory;
  paidBy: string;
  method: SplitMethod;
  selected: string[];
  percents: Record<string, string>;
  exacts: Record<string, string>;
  date: string;
  time: string;
  comment: string;
}

function initialState(expense: Expense | undefined, trip: Trip, members: TripMember[], meId: string): FormState {
  const active = activeMembers(members).map((member) => member.id);
  if (!expense) {
    const today = localDateString();
    return {
      amount: '',
      title: '',
      category: 'other',
      paidBy: active.includes(meId) ? meId : (active[0] ?? meId),
      method: 'equal',
      selected: active,
      percents: {},
      exacts: {},
      date: today,
      time: '',
      comment: '',
    };
  }
  return {
    amount: minorToInput(expense.amountMinor, trip.currency).replace(/\.00$/, ''),
    title: expense.title,
    category: expense.category,
    paidBy: expense.paidBy,
    method: expense.splitMethod,
    selected: expense.splits.map((split) => split.userId),
    percents: Object.fromEntries(expense.splits.map((split) => [split.userId, split.percentBp === null ? '' : bpToInput(split.percentBp)])),
    exacts: Object.fromEntries(expense.splits.map((split) => [split.userId, minorToInput(split.amountMinor, trip.currency)])),
    date: expense.expenseDate,
    time: expense.expenseTime ?? '',
    comment: expense.description ?? '',
  };
}

interface SplitPreview {
  input: SplitInput | null;
  shares: SplitShare[] | null;
  message: string | null;
}

/** Предпросмотр на том же коде, что и сервер. Итоговые суммы всё равно считает сервер. */
function buildPreview(form: FormState, amountMinor: number | null, participantIds: string[], trip: Trip): SplitPreview {
  let input: SplitInput;
  if (form.method === 'equal' || form.method === 'selected') {
    if (form.selected.length === 0) return { input: null, shares: null, message: t('expense.errorParticipants') };
    input = { method: form.method, participants: form.selected };
  } else if (form.method === 'percent') {
    const shares: { userId: string; percentBp: number }[] = [];
    let total = 0;
    for (const userId of participantIds) {
      const raw = form.percents[userId]?.trim() ?? '';
      if (raw === '') continue;
      const bp = parsePercentToBp(raw);
      if (bp === null) return { input: null, shares: null, message: t('expense.errorPercentInvalid') };
      total += bp;
      shares.push({ userId, percentBp: bp });
    }
    if (shares.length === 0) return { input: null, shares: null, message: t('expense.errorParticipants') };
    if (total !== 10_000) {
      return { input: null, shares: null, message: t('expense.errorPercent', { value: `${bpToInput(total).replace('.', ',')}%` }) };
    }
    input = { method: 'percent', shares };
  } else {
    const shares: { userId: string; amountMinor: number }[] = [];
    let total = 0;
    for (const userId of participantIds) {
      const raw = form.exacts[userId]?.trim() ?? '';
      if (raw === '') continue;
      const minor = parseAmountToMinor(raw, trip.currency);
      if (minor === null) return { input: null, shares: null, message: t('expense.errorExactInvalid') };
      total += minor;
      shares.push({ userId, amountMinor: minor });
    }
    if (shares.length === 0) return { input: null, shares: null, message: t('expense.errorParticipants') };
    if (amountMinor !== null && total !== amountMinor) {
      return {
        input: null,
        shares: null,
        message: t('expense.errorExact', { value: formatMoney(amountMinor - total, trip.currency, { keepZeros: true }) }),
      };
    }
    input = { method: 'exact', shares };
  }

  if (amountMinor === null || amountMinor <= 0) return { input, shares: null, message: null };
  try {
    return { input, shares: computeSplit(amountMinor, input), message: null };
  } catch {
    return { input: null, shares: null, message: t('error.VALIDATION_ERROR') };
  }
}

export function ExpenseSheet({ trip, members, expense, onClose }: { trip: Trip; members: TripMember[]; expense?: Expense; onClose: () => void }) {
  const me = useMe();
  const [current, setCurrent] = useState(expense);
  const [form, setForm] = useState(() => initialState(expense, trip, members, me.id));
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  // Ключ живёт, пока форма открыта: повтор после обрыва связи не создаст второй расход.
  const idempotencyKey = useRef(newIdempotencyKey());

  useEffect(() => {
    if (!expense) amountRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((previous) => ({ ...previous, [key]: value }));

  // Бывшие участники показываются, только если уже есть в этом расходе.
  const participants = useMemo(() => {
    const involved = new Set([...(current?.splits.map((split) => split.userId) ?? []), current?.paidBy]);
    return members.filter((member) => member.leftAt === null || involved.has(member.id));
  }, [members, current]);
  const participantIds = participants.map((member) => member.id);

  const amountMinor = parseAmountToMinor(form.amount, trip.currency);
  const amountValid = amountMinor !== null && amountMinor > 0;
  const preview = buildPreview(form, amountValid ? amountMinor : null, participantIds, trip);

  const changeMethod = (method: SplitMethod) => {
    setForm((previous) => {
      // «Поровну» с выбором участников остаётся как есть: повторное нажатие не сбрасывает галочки.
      if (method === 'equal' && previous.method === 'selected') return previous;
      const next: FormState = { ...previous, method };
      if (method === 'equal') next.selected = activeMembers(members).map((member) => member.id);
      const ids = previous.selected.length > 0 ? previous.selected : participantIds;
      // Переход к процентам и суммам начинается с честного деления: остаётся поправить цифры.
      if (method === 'percent' && Object.values(previous.percents).every((value) => !value)) {
        const equal = computeSplit(10_000, { method: 'selected', participants: ids });
        next.percents = Object.fromEntries(equal.map((share) => [share.userId, bpToInput(share.amountMinor)]));
      }
      if (method === 'exact' && amountValid && Object.values(previous.exacts).every((value) => !value)) {
        const equal = computeSplit(amountMinor, { method: 'selected', participants: ids });
        next.exacts = Object.fromEntries(equal.map((share) => [share.userId, minorToInput(share.amountMinor, trip.currency)]));
      }
      return next;
    });
  };

  const toggleSelected = (userId: string) => {
    setForm((previous) => {
      const selected = previous.selected.includes(userId) ? previous.selected.filter((id) => id !== userId) : [...previous.selected, userId];
      const everyone = activeMembers(members).every((member) => selected.includes(member.id));
      return { ...previous, selected, method: everyone && selected.length === activeMembers(members).length ? 'equal' : 'selected' };
    });
  };

  const errors = {
    amount: amountValid ? null : t('expense.errorAmount'),
    title: form.title.trim() ? null : t('expense.errorTitle'),
  };

  const submit = async () => {
    setAttempted(true);
    if (errors.amount || errors.title || !preview.input || !amountValid) return;
    setSaving(true);
    setFailure(null);
    const body = {
      title: form.title.trim(),
      description: form.comment.trim() || null,
      category: form.category,
      amountMinor,
      paidBy: form.paidBy,
      split: preview.input,
      expenseDate: form.date,
      expenseTime: form.time || null,
    };
    try {
      if (current) {
        await api(`/trips/${trip.id}/expenses/${current.id}`, { method: 'PATCH', body: { ...body, version: current.version } });
      } else {
        await api(`/trips/${trip.id}/expenses`, { method: 'POST', body, idempotencyKey: idempotencyKey.current });
      }
      await invalidate(`/trips/${trip.id}`, '/trips');
      toast(t(current ? 'expense.saved' : 'expense.added'));
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) setConflict(true);
      else setFailure(`${t('expense.saveFailed')}. ${describeError(error)}`);
    } finally {
      setSaving(false);
    }
  };

  const reloadAfterConflict = async () => {
    if (!current) return;
    try {
      const fresh = await api<Expense>(`/trips/${trip.id}/expenses/${current.id}`);
      if (fresh.deletedAt !== null) {
        setFailure(t('error.NOT_FOUND'));
        setConflict(false);
        return;
      }
      setCurrent(fresh);
      setForm(initialState(fresh, trip, members, me.id));
      setConflict(false);
      void invalidate(`/trips/${trip.id}`);
    } catch (error) {
      setFailure(describeError(error));
    }
  };

  const remove = async () => {
    if (!current) return;
    setDeleting(true);
    try {
      await deleteExpense(trip, current);
      onClose();
    } catch (error) {
      toastError(error);
      setConfirmingDelete(false);
      if (error instanceof ApiError && error.status === 409) setConflict(true);
    } finally {
      setDeleting(false);
    }
  };

  const splitLabel = () => {
    if (form.method === 'percent') return t('expense.split.percent');
    if (form.method === 'exact') return t('expense.split.exact');
    if (form.method === 'equal') return t('expense.splitAll');
    return participants
      .filter((member) => form.selected.includes(member.id))
      .map((member) => member.displayName)
      .join(', ');
  };

  const shareOf = (userId: string) => preview.shares?.find((share) => share.userId === userId)?.amountMinor;

  return (
    <Sheet
      title={t(current ? 'expense.editTitle' : 'expense.createTitle')}
      onClose={onClose}
      footer={
        <Button className="w-full" loading={saving} disabled={conflict} onClick={() => void submit()}>
          {saving ? t('common.saving') : t(current ? 'common.save' : 'expense.add')}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {failure && <Notice tone="danger">{failure}</Notice>}
        {conflict && (
          <Notice
            tone="warn"
            action={
              <Button size="sm" variant="secondary" onClick={() => void reloadAfterConflict()}>
                {t('expense.conflictAction')}
              </Button>
            }
          >
            <b>{t('expense.conflictTitle')}.</b> {t('expense.conflictText')}
          </Notice>
        )}

        <Field label={t('expense.amount')} error={attempted ? errors.amount : null}>
          {(id) => (
            <div className="relative">
              <input
                id={id}
                ref={amountRef}
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                value={form.amount}
                onChange={(event) => set('amount', event.target.value)}
                className={cx(inputClass, 'tabular min-h-14 pr-16 !text-[26px] font-bold')}
              />
              <span className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-lg font-bold text-ink-3">
                {CURRENCIES[trip.currency].symbol}
              </span>
            </div>
          )}
        </Field>

        <Field label={t('expense.description')} error={attempted ? errors.title : null}>
          {(id) => (
            <TextInput
              id={id}
              value={form.title}
              maxLength={120}
              placeholder={t('expense.descriptionPlaceholder')}
              onChange={(event) => set('title', event.target.value)}
            />
          )}
        </Field>

        {participants.length > 1 && (
          <div>
            <p className="mb-1.5 text-[13px] font-bold text-ink-2">{t('expense.paidBy')}</p>
            <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
              {participants.map((member) => (
                <Chip key={member.id} selected={form.paidBy === member.id} onClick={() => set('paidBy', member.id)}>
                  <Avatar name={member.displayName} url={member.avatarUrl} size={24} />
                  {member.id === me.id ? `${member.displayName} (${t('common.you')})` : member.displayName}
                </Chip>
              ))}
            </div>
          </div>
        )}

        {participants.length > 1 && (
          <Disclosure
            title={t('expense.splitBetween')}
            value={splitLabel()}
            defaultOpen={Boolean(expense) && expense?.splitMethod !== 'equal'}
            forceOpen={attempted && Boolean(preview.message)}
          >
            <Segmented<SplitMethod>
              label={t('expense.splitBetween')}
              value={form.method === 'selected' ? 'equal' : form.method}
              onChange={changeMethod}
              options={[
                { value: 'equal', label: t('expense.split.equal') },
                { value: 'percent', label: t('expense.split.percent') },
                { value: 'exact', label: t('expense.split.exact') },
              ]}
            />

            <ul className="flex flex-col">
              {participants.map((member) => {
                const share = shareOf(member.id);
                const selectable = form.method === 'equal' || form.method === 'selected';
                const included = form.selected.includes(member.id);
                return (
                  <li key={member.id} className="flex min-h-12 items-center gap-2.5 border-b border-line py-1 last:border-b-0">
                    {selectable ? (
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={included}
                        onClick={() => toggleSelected(member.id)}
                        className="press flex min-h-11 min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        <span
                          aria-hidden
                          className={cx(
                            'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 text-[13px] font-bold',
                            included ? 'border-accent bg-accent text-on-accent' : 'border-line',
                          )}
                        >
                          {included ? '✓' : ''}
                        </span>
                        <Avatar name={member.displayName} url={member.avatarUrl} size={28} />
                        <span className="truncate text-sm font-bold">{member.displayName}</span>
                      </button>
                    ) : (
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <Avatar name={member.displayName} url={member.avatarUrl} size={28} />
                        <span className="truncate text-sm font-bold">{member.displayName}</span>
                      </div>
                    )}

                    {selectable && included && share !== undefined && (
                      <span className="tabular shrink-0 text-sm text-ink-2">{formatMoney(share, trip.currency)}</span>
                    )}
                    {form.method === 'percent' && (
                      <div className="relative w-24 shrink-0">
                        <input
                          inputMode="decimal"
                          aria-label={`${t('expense.split.percent')}: ${member.displayName}`}
                          value={form.percents[member.id] ?? ''}
                          placeholder="0"
                          onChange={(event) => set('percents', { ...form.percents, [member.id]: event.target.value })}
                          className={cx(inputClass, 'tabular !min-h-10 pr-7 text-right')}
                        />
                        <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-sm text-ink-3">%</span>
                      </div>
                    )}
                    {form.method === 'exact' && (
                      <input
                        inputMode="decimal"
                        aria-label={`${t('expense.split.exact')}: ${member.displayName}`}
                        value={form.exacts[member.id] ?? ''}
                        placeholder="0"
                        onChange={(event) => set('exacts', { ...form.exacts, [member.id]: event.target.value })}
                        className={cx(inputClass, 'tabular !min-h-10 w-28 shrink-0 text-right')}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
            {preview.message && (
              <p role={attempted ? 'alert' : undefined} className={cx('mt-1.5 text-[13px]', attempted ? 'text-danger' : 'text-ink-2')}>
                {preview.message}
              </p>
            )}
          </Disclosure>
        )}

        <Disclosure
          title={t('expense.more')}
          value={t(`category.${form.category}`)}
          defaultOpen={Boolean(expense?.description || expense?.expenseTime)}
        >
          <div className="flex flex-wrap gap-2">
            {EXPENSE_CATEGORIES.map((category) => {
              const Icon = CATEGORY_ICONS[category];
              return (
                <Chip key={category} selected={form.category === category} onClick={() => set('category', category)}>
                  <Icon size={16} aria-hidden />
                  {t(`category.${category}`)}
                </Chip>
              );
            })}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('expense.date')}>
              {(id) => <TextInput id={id} type="date" value={form.date} onChange={(event) => set('date', event.target.value)} />}
            </Field>
            <Field label={t('expense.time')}>
              {(id) => <TextInput id={id} type="time" value={form.time} onChange={(event) => set('time', event.target.value)} />}
            </Field>
          </div>
          <Field label={t('expense.comment')}>
            {(id) => (
              <textarea
                id={id}
                rows={2}
                maxLength={500}
                value={form.comment}
                onChange={(event) => set('comment', event.target.value)}
                className={cx(inputClass, 'py-3')}
              />
            )}
          </Field>
        </Disclosure>

        {current && (
          <Button variant="ghost" icon={Trash2} disabled={saving} onClick={() => setConfirmingDelete(true)}>
            {t('expense.delete')}
          </Button>
        )}
      </div>
      {confirmingDelete && current && (
        <ConfirmDialog
          title={t('expense.deleteConfirmTitle')}
          text={t('expense.deleteConfirmText', { title: current.title })}
          confirmLabel={t('common.delete')}
          danger
          loading={deleting}
          onConfirm={() => void remove()}
          onCancel={() => setConfirmingDelete(false)}
        />
      )}
    </Sheet>
  );
}
