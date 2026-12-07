/**
 * balance = paid - owed + settlements_sent - settlements_received
 * Положительный баланс — участник должен получить деньги, отрицательный — вернуть.
 */

export interface BalanceInput {
  /** Все, кто когда-либо участвовал в поездке или фигурирует в её записях. */
  userIds: string[];
  /** Фактические оплаты действующих расходов. */
  paid: { userId: string; amountMinor: number }[];
  /** Доли действующих расходов. */
  owed: { userId: string; amountMinor: number }[];
  /** Только подтверждённые переводы. */
  settlements: { senderId: string; receiverId: string; amountMinor: number }[];
}

export interface MemberBalance {
  userId: string;
  paidMinor: number;
  owedMinor: number;
  sentMinor: number;
  receivedMinor: number;
  balanceMinor: number;
}

export interface Transfer {
  fromUserId: string;
  toUserId: string;
  amountMinor: number;
}

export function computeBalances(input: BalanceInput): MemberBalance[] {
  const rows = new Map<string, MemberBalance>();
  const row = (userId: string): MemberBalance => {
    let existing = rows.get(userId);
    if (!existing) {
      existing = { userId, paidMinor: 0, owedMinor: 0, sentMinor: 0, receivedMinor: 0, balanceMinor: 0 };
      rows.set(userId, existing);
    }
    return existing;
  };

  for (const userId of input.userIds) row(userId);
  for (const item of input.paid) row(item.userId).paidMinor += item.amountMinor;
  for (const item of input.owed) row(item.userId).owedMinor += item.amountMinor;
  for (const item of input.settlements) {
    row(item.senderId).sentMinor += item.amountMinor;
    row(item.receiverId).receivedMinor += item.amountMinor;
  }

  const result = [...rows.values()];
  for (const item of result) {
    item.balanceMinor = item.paidMinor - item.owedMinor + item.sentMinor - item.receivedMinor;
  }
  return result;
}

/** Сумма всех балансов обязана быть нулевой, иначе данные неконсистентны. */
export function balancesAreConsistent(balances: Pick<MemberBalance, 'balanceMinor'>[]): boolean {
  return balances.reduce((sum, item) => sum + item.balanceMinor, 0) === 0;
}

/**
 * Сокращает число переводов: сначала взаимно гасит участников с одинаковыми по модулю
 * балансами, затем жадно сводит наибольшего должника с наибольшим кредитором.
 * Переводов всегда не больше n − 1. Результат не зависит от порядка входных данных.
 */
export function simplifyDebts(balances: Pick<MemberBalance, 'userId' | 'balanceMinor'>[]): Transfer[] {
  if (!balancesAreConsistent(balances)) throw new Error('Balances do not sum to zero');

  const byAmountThenId = (a: { amount: number; userId: string }, b: { amount: number; userId: string }) =>
    b.amount - a.amount || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0);

  const debtors = balances
    .filter((item) => item.balanceMinor < 0)
    .map((item) => ({ userId: item.userId, amount: -item.balanceMinor }))
    .sort(byAmountThenId);
  const creditors = balances
    .filter((item) => item.balanceMinor > 0)
    .map((item) => ({ userId: item.userId, amount: item.balanceMinor }))
    .sort(byAmountThenId);

  const transfers: Transfer[] = [];

  for (const debtor of debtors) {
    const match = creditors.find((creditor) => creditor.amount === debtor.amount);
    if (match) {
      transfers.push({ fromUserId: debtor.userId, toUserId: match.userId, amountMinor: debtor.amount });
      debtor.amount = 0;
      match.amount = 0;
    }
  }

  const remainingDebtors = debtors.filter((item) => item.amount > 0);
  const remainingCreditors = creditors.filter((item) => item.amount > 0);
  while (remainingDebtors.length > 0 && remainingCreditors.length > 0) {
    remainingDebtors.sort(byAmountThenId);
    remainingCreditors.sort(byAmountThenId);
    const debtor = remainingDebtors[0]!;
    const creditor = remainingCreditors[0]!;
    const amount = Math.min(debtor.amount, creditor.amount);
    transfers.push({ fromUserId: debtor.userId, toUserId: creditor.userId, amountMinor: amount });
    debtor.amount -= amount;
    creditor.amount -= amount;
    if (debtor.amount === 0) remainingDebtors.shift();
    if (creditor.amount === 0) remainingCreditors.shift();
  }

  return transfers;
}
