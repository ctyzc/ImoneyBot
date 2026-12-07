import { isValidMinor } from './money';

export const SPLIT_METHODS = ['equal', 'selected', 'percent', 'exact'] as const;
export type SplitMethod = (typeof SPLIT_METHODS)[number];

/** equal — все участники поездки, selected — выбранные поровну, percent — проценты в б.п., exact — точные суммы. */
export type SplitInput =
  | { method: 'equal' | 'selected'; participants: string[] }
  | { method: 'percent'; shares: { userId: string; percentBp: number }[] }
  | { method: 'exact'; shares: { userId: string; amountMinor: number }[] };

export interface SplitShare {
  userId: string;
  amountMinor: number;
  percentBp: number | null;
}

export type SplitErrorCode =
  | 'INVALID_AMOUNT'
  | 'NO_PARTICIPANTS'
  | 'DUPLICATE_PARTICIPANT'
  | 'INVALID_PERCENT'
  | 'PERCENT_SUM_MISMATCH'
  | 'INVALID_SHARE'
  | 'EXACT_SUM_MISMATCH';

export class SplitError extends Error {
  constructor(readonly code: SplitErrorCode) {
    super(code);
    this.name = 'SplitError';
  }
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertUnique(ids: string[]): void {
  if (ids.length === 0) throw new SplitError('NO_PARTICIPANTS');
  if (new Set(ids).size !== ids.length) throw new SplitError('DUPLICATE_PARTICIPANT');
}

/**
 * Рассчитывает доли расхода. Сумма долей всегда в точности равна amountMinor.
 * Остаток от округления детерминированно распределяется по одной минимальной
 * единице: при равном делении — по возрастанию ID участника, при процентах —
 * по наибольшему дробному остатку, при равенстве — по возрастанию ID.
 */
export function computeSplit(amountMinor: number, input: SplitInput): SplitShare[] {
  if (!isValidMinor(amountMinor) || amountMinor === 0) throw new SplitError('INVALID_AMOUNT');

  let shares: SplitShare[];
  switch (input.method) {
    case 'equal':
    case 'selected':
      shares = splitEqually(amountMinor, input.participants);
      break;
    case 'percent':
      shares = splitByPercent(amountMinor, input.shares);
      break;
    case 'exact':
      shares = splitExact(amountMinor, input.shares);
      break;
  }

  const total = shares.reduce((sum, share) => sum + share.amountMinor, 0);
  if (total !== amountMinor) throw new Error('Split invariant violated');
  return shares;
}

function splitEqually(amountMinor: number, participants: string[]): SplitShare[] {
  assertUnique(participants);
  const sorted = [...participants].sort(compareIds);
  const base = Math.floor(amountMinor / sorted.length);
  const remainder = amountMinor - base * sorted.length;
  return sorted.map((userId, index) => ({
    userId,
    amountMinor: base + (index < remainder ? 1 : 0),
    percentBp: null,
  }));
}

function splitByPercent(amountMinor: number, shares: { userId: string; percentBp: number }[]): SplitShare[] {
  assertUnique(shares.map((share) => share.userId));
  let totalBp = 0;
  for (const share of shares) {
    if (!Number.isInteger(share.percentBp) || share.percentBp < 0 || share.percentBp > 10_000) {
      throw new SplitError('INVALID_PERCENT');
    }
    totalBp += share.percentBp;
  }
  if (totalBp !== 10_000) throw new SplitError('PERCENT_SUM_MISMATCH');

  const rows = shares
    .map((share) => {
      // amountMinor ≤ 1e11, percentBp ≤ 1e4: произведение — безопасное целое.
      const product = amountMinor * share.percentBp;
      const amount = Math.floor(product / 10_000);
      return { ...share, amount, fraction: product - amount * 10_000 };
    })
    .sort((a, b) => compareIds(a.userId, b.userId));

  let remainder = amountMinor - rows.reduce((sum, row) => sum + row.amount, 0);
  const byFraction = [...rows].sort((a, b) => b.fraction - a.fraction || compareIds(a.userId, b.userId));
  for (const row of byFraction) {
    if (remainder === 0) break;
    if (row.percentBp === 0) continue;
    row.amount += 1;
    remainder -= 1;
  }

  return rows.map((row) => ({ userId: row.userId, amountMinor: row.amount, percentBp: row.percentBp }));
}

function splitExact(amountMinor: number, shares: { userId: string; amountMinor: number }[]): SplitShare[] {
  assertUnique(shares.map((share) => share.userId));
  let total = 0;
  for (const share of shares) {
    if (!isValidMinor(share.amountMinor)) throw new SplitError('INVALID_SHARE');
    total += share.amountMinor;
  }
  if (total !== amountMinor) throw new SplitError('EXACT_SUM_MISMATCH');
  return [...shares]
    .sort((a, b) => compareIds(a.userId, b.userId))
    .map((share) => ({ userId: share.userId, amountMinor: share.amountMinor, percentBp: null }));
}
