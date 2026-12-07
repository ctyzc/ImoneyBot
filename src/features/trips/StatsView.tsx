import { lazy, Suspense } from 'react';
import { formatMoney } from '../../../shared/finance';
import type { Trip, TripMember, TripSummary } from '../../../shared/types';
import { Card, SectionTitle, Spinner } from '../../components/ui';
import { BalanceDetails } from '../balances/Balances';
import { CATEGORY_ICONS } from '../expenses/categories';
import { formatPercent } from '../../lib/format';
import { t } from '../../lib/i18n';

const PayerDonut = lazy(() => import('../balances/PayerDonut'));

/** Подробности поездки: на главный экран поездки выносятся только итог и долги. */
export function StatsView({ trip, members, summary }: { trip: Trip; members: TripMember[]; summary: TripSummary }) {
  const money = (minor: number) => formatMoney(minor, trip.currency);
  const hasExpenses = summary.totalSpentMinor > 0;

  return (
    <div className="flex flex-col gap-5">
      {hasExpenses && (
        <div>
          <SectionTitle>{t('overview.whoPaid')}</SectionTitle>
          <Card>
            <Suspense fallback={<Spinner />}>
              <PayerDonut balances={summary.balances} members={members} currency={trip.currency} totalMinor={summary.totalSpentMinor} />
            </Suspense>
          </Card>
        </div>
      )}

      <BalanceDetails trip={trip} members={members} summary={summary} />

      {hasExpenses && (
        <div>
          <SectionTitle>{t('overview.categories')}</SectionTitle>
          <Card className="flex flex-col gap-3">
            {summary.categories.map((item) => {
              const Icon = CATEGORY_ICONS[item.category];
              const bp = Math.round((item.amountMinor * 10_000) / summary.totalSpentMinor);
              return (
                <div key={item.category}>
                  <div className="flex items-center gap-2 text-sm">
                    <Icon size={16} className="shrink-0 text-ink-2" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{t(`category.${item.category}`)}</span>
                    <span className="tabular text-[13px] text-ink-2">{formatPercent(bp)}</span>
                    <span className="tabular font-bold">{money(item.amountMinor)}</span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2">
                    <div className="h-full rounded-full bg-ink-3 transition-[width] duration-200" style={{ width: `${bp / 100}%` }} />
                  </div>
                </div>
              );
            })}
          </Card>
        </div>
      )}
    </div>
  );
}
