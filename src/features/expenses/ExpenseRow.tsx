import { formatMoney, type CurrencyCode } from '../../../shared/finance';
import type { Expense, TripMember } from '../../../shared/types';
import { formatShortDate } from '../../lib/format';
import { t } from '../../lib/i18n';
import { memberName } from '../../lib/members';
import { CATEGORY_ICONS } from './categories';

export function ExpenseRow({
  expense,
  members,
  currency,
  onClick,
}: {
  expense: Expense;
  members: TripMember[];
  currency: CurrencyCode;
  onClick?: () => void;
}) {
  const Icon = CATEGORY_ICONS[expense.category];
  const payer = memberName(members, expense.paidBy, t('common.formerMember'));
  const content = (
    <>
      <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-ink-2">
        <Icon size={19} aria-label={t(`category.${expense.category}`)} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className="truncate font-bold">{expense.title}</span>
          <span className="tabular shrink-0 font-bold">{formatMoney(expense.amountMinor, currency)}</span>
        </span>
        <span className="mt-0.5 block truncate text-[13px] text-ink-2">
          {payer} · {formatShortDate(expense.expenseDate)}
        </span>
      </span>
    </>
  );

  if (!onClick) return <div className="anim-rise flex items-center gap-3 py-2.5">{content}</div>;
  return (
    <button type="button" onClick={onClick} className="press anim-rise flex w-full items-center gap-3 py-2.5 text-left">
      {content}
    </button>
  );
}
