import { useEffect, useMemo, useState } from 'react';
import { ArchiveRestore, Receipt, Search, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { EXPENSE_CATEGORIES, type Expense, type ExpensePage, type Trip, type TripMember } from '../../../shared/types';
import { Button, Card, cx, EmptyState, ErrorState, Field, inputClass, SectionTitle, Spinner, TextInput, toastError } from '../../components/ui';
import { t } from '../../lib/i18n';
import { api } from '../../services/api';
import { useQuery } from '../../services/queryStore';
import { restoreExpense } from './actions';
import { ExpenseRow } from './ExpenseRow';

interface Filters {
  q: string;
  category: string;
  paidBy: string;
  participant: string;
  from: string;
  to: string;
  sort: string;
}

const EMPTY_FILTERS: Filters = { q: '', category: '', paidBy: '', participant: '', from: '', to: '', sort: 'date_desc' };

function buildQuery(filters: Filters, deleted: boolean, offset: number): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value && !(key === 'sort' && value === 'date_desc')) params.set(key, value);
  }
  if (deleted) params.set('deleted', '1');
  if (offset > 0) params.set('offset', String(offset));
  const text = params.toString();
  return text ? `?${text}` : '';
}

export function ExpensesTab({ trip, members, onEdit }: { trip: Trip; members: TripMember[]; onEdit: (expense: Expense) => void }) {
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [search, setSearch] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [extra, setExtra] = useState<Expense[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setFilters((previous) => ({ ...previous, q: search.trim() })), 350);
    return () => window.clearTimeout(timer);
  }, [search]);

  const basePath = `/trips/${trip.id}/expenses`;
  const page = useQuery<ExpensePage>(`${basePath}${buildQuery(filters, showDeleted, 0)}`);

  // Новая первая страница (фильтр или синхронизация) сбрасывает догруженные страницы.
  useEffect(() => {
    setExtra([]);
    setNextOffset(page.data?.nextOffset ?? null);
  }, [page.data]);

  const items = useMemo(() => [...(page.data?.items ?? []), ...extra], [page.data, extra]);
  const filtered = Object.entries(filters).some(([key, value]) => (key === 'sort' ? value !== 'date_desc' : Boolean(value)));

  const loadMore = async () => {
    if (nextOffset === null) return;
    setLoadingMore(true);
    try {
      const more = await api<ExpensePage>(`${basePath}${buildQuery(filters, showDeleted, nextOffset)}`);
      setExtra((previous) => [...previous, ...more.items]);
      setNextOffset(more.nextOffset);
    } catch (error) {
      toastError(error);
    } finally {
      setLoadingMore(false);
    }
  };

  const closeOrOpenSearch = () => {
    // Закрытый поиск не должен незаметно оставлять список отфильтрованным.
    if (showSearch) {
      setFilters(EMPTY_FILTERS);
      setSearch('');
      setShowFilters(false);
      setShowDeleted(false);
    }
    setShowSearch(!showSearch);
  };

  const setFilter = (key: keyof Filters, value: string) => setFilters((previous) => ({ ...previous, [key]: value }));
  const readOnly = trip.status === 'archived';

  return (
    <div>
      <SectionTitle
        action={
          <button
            type="button"
            aria-label={t(showSearch ? 'common.close' : 'expense.search')}
            aria-expanded={showSearch}
            onClick={closeOrOpenSearch}
            className="press inline-flex h-8 w-8 items-center justify-center rounded-full text-ink-2"
          >
            {showSearch ? <X size={18} aria-hidden /> : <Search size={18} aria-hidden />}
          </button>
        }
      >
        {t('expense.listTitle')}
      </SectionTitle>
      <div className="flex flex-col gap-3">
        {showSearch && (
          <div className="anim-rise flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Search size={18} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3" aria-hidden />
              <TextInput
                type="search"
                aria-label={t('expense.search')}
                className="pl-10"
                placeholder={t('expense.search')}
                autoFocus
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <button
              type="button"
              aria-label={t('expense.filters')}
              aria-expanded={showFilters}
              onClick={() => setShowFilters((value) => !value)}
              className={cx(
                'press inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border',
                showFilters || filtered ? 'border-accent-ink bg-accent-soft text-accent-ink' : 'border-line bg-surface-2 text-ink-2',
              )}
            >
              <SlidersHorizontal size={18} aria-hidden />
            </button>
          </div>
        )}

        {showSearch && showFilters && (
          <Card className="anim-rise grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <Field label={t('expense.sort')}>
                {(id) => (
                  <select id={id} className={inputClass} value={filters.sort} onChange={(event) => setFilter('sort', event.target.value)}>
                    <option value="date_desc">{t('expense.sort.date_desc')}</option>
                    <option value="date_asc">{t('expense.sort.date_asc')}</option>
                    <option value="amount_desc">{t('expense.sort.amount_desc')}</option>
                    <option value="amount_asc">{t('expense.sort.amount_asc')}</option>
                  </select>
                )}
              </Field>
            </div>
            <div className="col-span-2">
              <Field label={t('expense.filter.category')}>
                {(id) => (
                  <select id={id} className={inputClass} value={filters.category} onChange={(event) => setFilter('category', event.target.value)}>
                    <option value="">{t('expense.filter.anyCategory')}</option>
                    {EXPENSE_CATEGORIES.map((category) => (
                      <option key={category} value={category}>
                        {t(`category.${category}`)}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            </div>
            <Field label={t('expense.filter.paidBy')}>
              {(id) => (
                <select id={id} className={inputClass} value={filters.paidBy} onChange={(event) => setFilter('paidBy', event.target.value)}>
                  <option value="">{t('expense.filter.any')}</option>
                  {members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.displayName}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={t('expense.filter.participant')}>
              {(id) => (
                <select id={id} className={inputClass} value={filters.participant} onChange={(event) => setFilter('participant', event.target.value)}>
                  <option value="">{t('expense.filter.any')}</option>
                  {members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.displayName}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={t('expense.filter.from')}>
              {(id) => <TextInput id={id} type="date" value={filters.from} onChange={(event) => setFilter('from', event.target.value)} />}
            </Field>
            <Field label={t('expense.filter.to')}>
              {(id) => <TextInput id={id} type="date" value={filters.to} onChange={(event) => setFilter('to', event.target.value)} />}
            </Field>
            <div className="col-span-2 flex gap-2">
              <Button
                variant="secondary"
                size="sm"
                className="flex-1"
                onClick={() => {
                  setFilters(EMPTY_FILTERS);
                  setSearch('');
                }}
              >
                {t('expense.resetFilters')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="flex-1"
                icon={showDeleted ? Receipt : Trash2}
                onClick={() => setShowDeleted((value) => !value)}
              >
                {showDeleted ? t('expense.showActive') : t('expense.showDeleted')}
              </Button>
            </div>
          </Card>
        )}

        {page.error && !page.data ? (
          <ErrorState error={page.error} onRetry={() => void page.refetch()} />
        ) : !page.data ? (
          <Spinner />
        ) : items.length === 0 ? (
          showDeleted ? (
            <EmptyState icon={Trash2} title={t('expense.deletedEmpty')} />
          ) : filtered ? (
            <EmptyState
              icon={Search}
              title={t('expense.emptyFiltered')}
              action={
                <Button
                  variant="secondary"
                  className="w-full"
                  onClick={() => {
                    setFilters(EMPTY_FILTERS);
                    setSearch('');
                  }}
                >
                  {t('expense.resetFilters')}
                </Button>
              }
            />
          ) : (
            <EmptyState icon={Receipt} title={t('expense.emptyTitle')} text={readOnly ? undefined : t('expense.emptyText')} />
          )
        ) : (
          <Card className="py-1.5">
            <ul className="divide-y divide-line">
              {items.map((expense) => (
                <li key={expense.id} className="flex items-center gap-1">
                  <div className="min-w-0 flex-1">
                    <ExpenseRow
                      expense={expense}
                      members={members}
                      currency={trip.currency}
                      {...(showDeleted || readOnly ? {} : { onClick: () => onEdit(expense) })}
                    />
                  </div>
                  {!readOnly && showDeleted && (
                    <button
                      type="button"
                      aria-label={`${t('expense.restore')}: ${expense.title}`}
                      onClick={() => void restoreExpense(trip, expense.id)}
                      className="press inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-accent-ink"
                    >
                      <ArchiveRestore size={18} aria-hidden />
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {nextOffset !== null && (
              <Button variant="ghost" className="w-full" loading={loadingMore} onClick={() => void loadMore()}>
                {t('common.more')}
              </Button>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
