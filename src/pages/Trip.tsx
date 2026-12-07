import { useEffect, useState } from 'react';
import { ArrowLeft, Plus, Settings, ShieldOff, UserPlus } from 'lucide-react';
import { formatMoney } from '../../shared/finance';
import type { Expense, Trip, TripDetails, TripSummary } from '../../shared/types';
import { Button, Card, cx, EmptyState, ErrorState, Notice, ProgressBar, Spinner } from '../components/ui';
import { DebtsSection } from '../features/balances/Balances';
import { ExpenseSheet } from '../features/expenses/ExpenseSheet';
import { ExpensesTab } from '../features/expenses/ExpensesTab';
import { InfoTab } from '../features/trips/InfoTab';
import { StatsView } from '../features/trips/StatsView';
import { TripFormSheet } from '../features/trips/TripFormSheet';
import { useTripSync } from '../hooks/useSync';
import { formatDateRange } from '../lib/format';
import { t } from '../lib/i18n';
import { goBack, navigate, useBackHandler } from '../lib/router';
import { getWebApp } from '../lib/telegram';
import { ApiError } from '../services/api';
import { useQuery } from '../services/queryStore';

type View = 'main' | 'stats' | 'manage';
type ExpenseEditor = { mode: 'closed' } | { mode: 'create' } | { mode: 'edit'; expense: Expense };

function SummaryCard({ trip, summary, onDetails }: { trip: Trip; summary: TripSummary; onDetails: () => void }) {
  const money = (minor: number) => formatMoney(minor, trip.currency);
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] text-ink-2">{t('overview.spent')}</div>
          <div className="tabular text-[26px] leading-tight font-bold [overflow-wrap:anywhere]">{money(summary.totalSpentMinor)}</div>
        </div>
        {summary.totalSpentMinor > 0 && (
          <button type="button" onClick={onDetails} className="press min-h-8 shrink-0 text-[13px] font-bold text-accent-ink">
            {t('trip.details')}
          </button>
        )}
      </div>
      {summary.budgetMinor !== null && summary.budgetUsedBp !== null && (
        <div>
          <ProgressBar bp={summary.budgetUsedBp} over={summary.overBudget} />
          <p className={cx('tabular mt-1.5 text-[13px]', summary.overBudget ? 'font-bold text-danger' : 'text-ink-2')}>
            {summary.overBudget
              ? t('overview.overBy', { amount: money(-summary.remainingMinor!) })
              : t('overview.leftOf', { left: money(summary.remainingMinor!), budget: money(summary.budgetMinor) })}
          </p>
        </div>
      )}
    </Card>
  );
}

export default function TripPage({ tripId }: { tripId: string }) {
  const details = useQuery<TripDetails>(`/trips/${tripId}`);
  const summary = useQuery<TripSummary>(`/trips/${tripId}/summary`);
  const [view, setView] = useState<View>('main');
  const [editor, setEditor] = useState<ExpenseEditor>({ mode: 'closed' });
  const [editingTrip, setEditingTrip] = useState(false);
  const { failed: syncFailed } = useTripSync(tripId, summary.data?.revision);

  useBackHandler(view !== 'main', () => setView('main'));
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [view]);

  const error = details.error ?? summary.error;
  const hasData = Boolean(details.data && summary.data);

  if (error instanceof ApiError && error.status === 403) {
    return (
      <EmptyState
        icon={ShieldOff}
        title={t('trip.noAccessTitle')}
        text={t('trip.noAccessText')}
        action={
          <Button variant="secondary" className="w-full" onClick={() => navigate('/', { replace: true })}>
            {t('trip.toHome')}
          </Button>
        }
      />
    );
  }
  if (error && !hasData) {
    return (
      <ErrorState
        error={error}
        onRetry={() => {
          void details.refetch();
          void summary.refetch();
        }}
      />
    );
  }
  if (!details.data || !summary.data) return <Spinner />;

  const { trip, members } = details.data;
  const readOnly = trip.status === 'archived';
  const alone = members.filter((member) => member.leftAt === null).length === 1;
  const subtitle = [trip.destination, formatDateRange(trip.startDate, trip.endDate)].filter(Boolean).join(' · ');

  return (
    <div className="anim-fade flex flex-col gap-4">
      <header>
        {!getWebApp() && (
          <button
            type="button"
            onClick={view === 'main' ? goBack : () => setView('main')}
            className="press mb-2 inline-flex min-h-10 items-center gap-1.5 text-sm font-bold text-ink-2"
          >
            <ArrowLeft size={18} aria-hidden />
            {t('common.back')}
          </button>
        )}
        {view === 'main' ? (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-[22px] leading-tight font-bold break-words">{trip.title}</h1>
              <p className="mt-1 text-sm text-ink-2">{subtitle}</p>
            </div>
            <button
              type="button"
              aria-label={t('trip.manageTitle')}
              onClick={() => setView('manage')}
              className="press inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-2 text-ink-2"
            >
              <Settings size={19} aria-hidden />
            </button>
          </div>
        ) : (
          <h1 className="text-[22px] leading-tight font-bold">{t(view === 'stats' ? 'trip.statsTitle' : 'trip.manageTitle')}</h1>
        )}
      </header>

      {syncFailed && <Notice tone="warn">{t('status.syncFailed')}</Notice>}
      {readOnly && view === 'main' && <Notice>{t('trip.archivedNote')}</Notice>}

      {view === 'main' && (
        <div className="anim-fade flex flex-col gap-4">
          <SummaryCard trip={trip} summary={summary.data} onDetails={() => setView('stats')} />
          {alone && !readOnly && (
            <Card className="flex flex-col gap-3">
              <p className="text-sm text-ink-2">{t('trip.aloneText')}</p>
              <Button variant="secondary" icon={UserPlus} onClick={() => setView('manage')}>
                {t('trip.inviteAction')}
              </Button>
            </Card>
          )}
          <DebtsSection trip={trip} members={members} summary={summary.data} />
          <ExpensesTab trip={trip} members={members} onEdit={(expense) => setEditor({ mode: 'edit', expense })} />
        </div>
      )}
      {view === 'stats' && (
        <div className="anim-fade flex flex-col gap-5">
          <StatsView trip={trip} members={members} summary={summary.data} />
        </div>
      )}
      {view === 'manage' && (
        <div className="anim-fade">
          <InfoTab trip={trip} members={members} onEdit={() => setEditingTrip(true)} />
        </div>
      )}

      {!readOnly && view === 'main' && (
        <div
          className="pointer-events-none fixed inset-x-0 bottom-0 z-20 mx-auto w-full max-w-[560px] px-4"
          style={{ paddingBottom: 'calc(var(--safe-bottom) + 16px)' }}
        >
          <Button className="pointer-events-auto w-full shadow-float" icon={Plus} onClick={() => setEditor({ mode: 'create' })}>
            {t('trip.addExpense')}
          </Button>
        </div>
      )}

      {editor.mode !== 'closed' && (
        <ExpenseSheet
          key={editor.mode === 'edit' ? editor.expense.id : 'new'}
          trip={trip}
          members={members}
          {...(editor.mode === 'edit' ? { expense: editor.expense } : {})}
          onClose={() => setEditor({ mode: 'closed' })}
        />
      )}
      {editingTrip && <TripFormSheet trip={trip} onClose={() => setEditingTrip(false)} />}
    </div>
  );
}
