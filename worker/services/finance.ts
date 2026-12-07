import {
  balancesAreConsistent,
  computeBalances,
  simplifyDebts,
  type MemberBalance,
} from '../../shared/finance';
import type { BalancesResponse, CategoryStat, ExpenseCategory, Settlement, Trip, TripSummary } from '../../shared/types';
import { toSettlement, type SettlementRow } from '../db/mappers';

/**
 * Все показатели выводятся агрегатами из расходов и компенсаций при каждом чтении:
 * ни один итог не хранится отдельно, поэтому разойтись с исходными данными им негде.
 */
export async function loadFinance(db: D1Database, trip: Trip): Promise<TripSummary> {
  const [paidResult, owedResult, categoryResult, settlementResult, memberResult] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT paid_by AS user_id, SUM(amount_minor) AS amount FROM expenses
         WHERE trip_id = ? AND deleted_at IS NULL GROUP BY paid_by`,
      )
      .bind(trip.id),
    db
      .prepare(
        `SELECT s.user_id, SUM(s.amount_minor) AS amount
         FROM expense_splits s JOIN expenses e ON e.id = s.expense_id
         WHERE e.trip_id = ? AND e.deleted_at IS NULL GROUP BY s.user_id`,
      )
      .bind(trip.id),
    db
      .prepare(
        `SELECT category, SUM(amount_minor) AS amount, COUNT(*) AS count FROM expenses
         WHERE trip_id = ? AND deleted_at IS NULL GROUP BY category ORDER BY amount DESC`,
      )
      .bind(trip.id),
    db
      .prepare(
        `SELECT * FROM settlements WHERE trip_id = ? AND status IN ('pending', 'confirmed')
         ORDER BY created_at DESC LIMIT 200`,
      )
      .bind(trip.id),
    db.prepare('SELECT user_id FROM trip_members WHERE trip_id = ? ORDER BY joined_at, user_id').bind(trip.id),
  ]);

  const paid = (paidResult!.results as { user_id: string; amount: number }[]).map((row) => ({
    userId: row.user_id,
    amountMinor: row.amount,
  }));
  const owed = (owedResult!.results as { user_id: string; amount: number }[]).map((row) => ({
    userId: row.user_id,
    amountMinor: row.amount,
  }));
  const categories: CategoryStat[] = (categoryResult!.results as { category: ExpenseCategory; amount: number; count: number }[]).map(
    (row) => ({ category: row.category, amountMinor: row.amount, count: row.count }),
  );
  const settlements: Settlement[] = (settlementResult!.results as unknown as SettlementRow[]).map(toSettlement);
  const userIds = (memberResult!.results as { user_id: string }[]).map((row) => row.user_id);

  const balances = computeBalances({
    userIds,
    paid,
    owed,
    settlements: settlements
      .filter((item) => item.status === 'confirmed')
      .map((item) => ({ senderId: item.senderId, receiverId: item.receiverId, amountMinor: item.amountMinor })),
  });

  const consistent = balancesAreConsistent(balances);
  if (!consistent) console.error('Finance integrity check failed', { tripId: trip.id });

  const totalSpentMinor = paid.reduce((sum, item) => sum + item.amountMinor, 0);
  const budget = trip.budgetMinor;
  return {
    currency: trip.currency,
    revision: trip.revision,
    totalSpentMinor,
    budgetMinor: budget,
    remainingMinor: budget === null ? null : budget - totalSpentMinor,
    budgetUsedBp: budget === null || budget === 0 ? null : Math.round((totalSpentMinor * 10_000) / budget),
    overBudget: budget !== null && totalSpentMinor > budget,
    categories,
    balances,
    transfers: consistent ? simplifyDebts(balances) : [],
    settlements,
    consistent,
  };
}

export function pickBalances(summary: TripSummary): BalancesResponse {
  const { balances, transfers, settlements, consistent } = summary;
  return { balances, transfers, settlements, consistent };
}

export function balanceOf(balances: MemberBalance[], userId: string): number {
  return balances.find((item) => item.userId === userId)?.balanceMinor ?? 0;
}
