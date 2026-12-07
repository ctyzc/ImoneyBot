import { describe, expect, it } from 'vitest';
import {
  balancesAreConsistent,
  bpToInput,
  computeBalances,
  computeSplit,
  formatMoney,
  minorToInput,
  parseAmountToMinor,
  parsePercentToBp,
  simplifyDebts,
  SplitError,
  tripPhase,
  type MemberBalance,
} from '../shared/finance';

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

describe('разбор денежных сумм', () => {
  it.each([
    ['12', 1200],
    ['12,5', 1250],
    ['12.50', 1250],
    ['0.01', 1],
    ['.5', 50],
    ['1 200,75', 120075],
    ['0', 0],
    ['007', 700],
    // 0.1 + 0.2 и 19.99 × 100 — классические ловушки плавающей точки.
    ['19.99', 1999],
    ['1.1', 110],
    ['4.35', 435],
  ])('«%s» → %i', (input, expected) => {
    expect(parseAmountToMinor(input)).toBe(expected);
  });

  it.each(['', 'abc', '-5', '1.234', '1,2,3', '1e5', '1000000001', '99999999999999999'])('отклоняет «%s»', (input) => {
    expect(parseAmountToMinor(input)).toBeNull();
  });

  it('форматирует суммы', () => {
    expect(formatMoney(123450, 'EUR')).toBe('1 234,50 €');
    expect(formatMoney(50000, 'EUR')).toBe('500 €');
    expect(formatMoney(-3000, 'USD')).toBe('−30 $');
    expect(formatMoney(5, 'RUB')).toBe('0,05 ₽');
    expect(minorToInput(5)).toBe('0.05');
    expect(minorToInput(1250)).toBe('12.50');
  });

  it('разбирает проценты в базисные пункты', () => {
    expect(parsePercentToBp('33,33')).toBe(3333);
    expect(parsePercentToBp('50')).toBe(5000);
    expect(parsePercentToBp('100')).toBe(10000);
    expect(parsePercentToBp('100.01')).toBeNull();
    expect(parsePercentToBp('1.234')).toBeNull();
    expect(bpToInput(3333)).toBe('33.33');
    expect(bpToInput(5000)).toBe('50');
    expect(bpToInput(1250)).toBe('12.5');
  });
});

describe('деление расходов', () => {
  it('делит 50/50 между двумя', () => {
    const shares = computeSplit(10000, { method: 'equal', participants: ['a', 'b'] });
    expect(shares.map((s) => s.amountMinor)).toEqual([5000, 5000]);
  });

  it('детерминированно распределяет остаток от округления', () => {
    const first = computeSplit(100, { method: 'equal', participants: ['c', 'a', 'b'] });
    const second = computeSplit(100, { method: 'equal', participants: ['b', 'c', 'a'] });
    expect(first).toEqual(second);
    expect(first).toEqual([
      { userId: 'a', amountMinor: 34, percentBp: null },
      { userId: 'b', amountMinor: 33, percentBp: null },
      { userId: 'c', amountMinor: 33, percentBp: null },
    ]);
  });

  it('один цент между двумя: сумма точна, вторая доля нулевая', () => {
    const shares = computeSplit(1, { method: 'equal', participants: ['a', 'b'] });
    expect(shares.map((s) => s.amountMinor)).toEqual([1, 0]);
  });

  it('только между выбранными', () => {
    const shares = computeSplit(3000, { method: 'selected', participants: ['b', 'd'] });
    expect(shares).toEqual([
      { userId: 'b', amountMinor: 1500, percentBp: null },
      { userId: 'd', amountMinor: 1500, percentBp: null },
    ]);
  });

  it('по процентам с методом наибольшего остатка', () => {
    const shares = computeSplit(10000, {
      method: 'percent',
      shares: [
        { userId: 'a', percentBp: 3333 },
        { userId: 'b', percentBp: 3333 },
        { userId: 'c', percentBp: 3334 },
      ],
    });
    expect(shares.map((s) => s.amountMinor)).toEqual([3333, 3333, 3334]);

    const rounded = computeSplit(101, {
      method: 'percent',
      shares: [
        { userId: 'a', percentBp: 2500 },
        { userId: 'b', percentBp: 2500 },
        { userId: 'c', percentBp: 5000 },
      ],
    });
    expect(sum(rounded.map((s) => s.amountMinor))).toBe(101);
    expect(rounded.map((s) => s.amountMinor)).toEqual([25, 25, 51]);
  });

  it('не начисляет остаток участнику с нулевым процентом', () => {
    const shares = computeSplit(7, {
      method: 'percent',
      shares: [
        { userId: 'a', percentBp: 0 },
        { userId: 'b', percentBp: 5000 },
        { userId: 'c', percentBp: 5000 },
      ],
    });
    expect(shares.find((s) => s.userId === 'a')!.amountMinor).toBe(0);
    expect(sum(shares.map((s) => s.amountMinor))).toBe(7);
  });

  it('по конкретным суммам', () => {
    const shares = computeSplit(1000, {
      method: 'exact',
      shares: [
        { userId: 'a', amountMinor: 700 },
        { userId: 'b', amountMinor: 300 },
      ],
    });
    expect(shares.map((s) => s.amountMinor)).toEqual([700, 300]);
  });

  it.each([
    ['нулевая сумма', 0, { method: 'equal', participants: ['a'] }, 'INVALID_AMOUNT'],
    ['отрицательная сумма', -100, { method: 'equal', participants: ['a'] }, 'INVALID_AMOUNT'],
    ['дробная сумма', 10.5, { method: 'equal', participants: ['a'] }, 'INVALID_AMOUNT'],
    ['нет участников', 100, { method: 'equal', participants: [] }, 'NO_PARTICIPANTS'],
    ['дубликат', 100, { method: 'selected', participants: ['a', 'a'] }, 'DUPLICATE_PARTICIPANT'],
    [
      'сумма процентов не 100',
      100,
      { method: 'percent', shares: [{ userId: 'a', percentBp: 5000 }, { userId: 'b', percentBp: 4999 }] },
      'PERCENT_SUM_MISMATCH',
    ],
    ['отрицательный процент', 100, { method: 'percent', shares: [{ userId: 'a', percentBp: -1 }] }, 'INVALID_PERCENT'],
    ['суммы не сходятся', 100, { method: 'exact', shares: [{ userId: 'a', amountMinor: 99 }] }, 'EXACT_SUM_MISMATCH'],
    ['отрицательная доля', 100, { method: 'exact', shares: [{ userId: 'a', amountMinor: -1 }, { userId: 'b', amountMinor: 101 }] }, 'INVALID_SHARE'],
  ] as const)('отклоняет: %s', (_name, amount, input, code) => {
    expect(() => computeSplit(amount, input as never)).toThrowError(SplitError);
    try {
      computeSplit(amount, input as never);
    } catch (error) {
      expect((error as SplitError).code).toBe(code);
    }
  });

  it('сумма долей всегда равна сумме расхода (перебор)', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    for (let amount = 1; amount <= 500; amount += 7) {
      for (let count = 1; count <= ids.length; count += 1) {
        const shares = computeSplit(amount, { method: 'selected', participants: ids.slice(0, count) });
        expect(sum(shares.map((s) => s.amountMinor))).toBe(amount);
        const values = shares.map((s) => s.amountMinor);
        expect(Math.max(...values) - Math.min(...values)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('выдерживает максимальную сумму без потери точности', () => {
    const shares = computeSplit(100_000_000_000, {
      method: 'percent',
      shares: [
        { userId: 'a', percentBp: 3333 },
        { userId: 'b', percentBp: 6667 },
      ],
    });
    expect(sum(shares.map((s) => s.amountMinor))).toBe(100_000_000_000);
  });
});

describe('балансы', () => {
  it('пример из ТЗ: Алексей 100, Мария 40, поровну', () => {
    const balances = computeBalances({
      userIds: ['alex', 'maria'],
      paid: [
        { userId: 'alex', amountMinor: 10000 },
        { userId: 'maria', amountMinor: 4000 },
      ],
      owed: [
        { userId: 'alex', amountMinor: 7000 },
        { userId: 'maria', amountMinor: 7000 },
      ],
      settlements: [],
    });
    expect(balances.find((b) => b.userId === 'alex')!.balanceMinor).toBe(3000);
    expect(balances.find((b) => b.userId === 'maria')!.balanceMinor).toBe(-3000);
    expect(simplifyDebts(balances)).toEqual([{ fromUserId: 'maria', toUserId: 'alex', amountMinor: 3000 }]);
  });

  it('подтверждённый перевод обнуляет балансы', () => {
    const balances = computeBalances({
      userIds: ['alex', 'maria'],
      paid: [
        { userId: 'alex', amountMinor: 20000 },
        { userId: 'maria', amountMinor: 6000 },
      ],
      owed: [
        { userId: 'alex', amountMinor: 13000 },
        { userId: 'maria', amountMinor: 13000 },
      ],
      settlements: [{ senderId: 'maria', receiverId: 'alex', amountMinor: 7000 }],
    });
    expect(balances.map((b) => b.balanceMinor)).toEqual([0, 0]);
    expect(simplifyDebts(balances)).toEqual([]);
  });

  it('участник без операций получает нулевой баланс', () => {
    const balances = computeBalances({ userIds: ['a'], paid: [], owed: [], settlements: [] });
    expect(balances).toEqual([{ userId: 'a', paidMinor: 0, owedMinor: 0, sentMinor: 0, receivedMinor: 0, balanceMinor: 0 }]);
  });
});

describe('упрощение долгов', () => {
  const b = (userId: string, balanceMinor: number) => ({ userId, balanceMinor });

  it('три участника', () => {
    expect(simplifyDebts([b('a', 3000), b('b', -1000), b('c', -2000)])).toEqual([
      { fromUserId: 'c', toUserId: 'a', amountMinor: 2000 },
      { fromUserId: 'b', toUserId: 'a', amountMinor: 1000 },
    ]);
  });

  it('четыре участника: сначала гасит точные пары', () => {
    const transfers = simplifyDebts([b('a', 5000), b('b', 2000), b('c', -5000), b('d', -2000)]);
    expect(transfers).toEqual([
      { fromUserId: 'c', toUserId: 'a', amountMinor: 5000 },
      { fromUserId: 'd', toUserId: 'b', amountMinor: 2000 },
    ]);
  });

  it('результат не зависит от порядка входа', () => {
    const input = [b('a', 700), b('b', -300), b('c', 100), b('d', -500)];
    expect(simplifyDebts(input)).toEqual(simplifyDebts([...input].reverse()));
  });

  it('отказывается работать с несходящимися балансами', () => {
    expect(() => simplifyDebts([b('a', 100), b('b', -99)])).toThrow();
  });

  it('случайные данные: переводы обнуляют балансы, их не больше n − 1', () => {
    // Детерминированный генератор, чтобы падение теста воспроизводилось.
    let seed = 42;
    const random = (max: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % max;
    };

    for (let round = 0; round < 300; round += 1) {
      const count = 2 + random(9);
      const ids = Array.from({ length: count }, (_, i) => `u${i}`);
      const paid: { userId: string; amountMinor: number }[] = [];
      const owed: { userId: string; amountMinor: number }[] = [];

      for (let expense = 0; expense < 1 + random(20); expense += 1) {
        const amount = 1 + random(100_000);
        const payer = ids[random(count)]!;
        const participants = ids.filter(() => random(2) === 0);
        const shares = computeSplit(amount, { method: 'selected', participants: participants.length ? participants : [payer] });
        paid.push({ userId: payer, amountMinor: amount });
        for (const share of shares) owed.push({ userId: share.userId, amountMinor: share.amountMinor });
      }

      const balances: MemberBalance[] = computeBalances({ userIds: ids, paid, owed, settlements: [] });
      expect(balancesAreConsistent(balances)).toBe(true);

      const transfers = simplifyDebts(balances);
      const nonZero = balances.filter((item) => item.balanceMinor !== 0).length;
      expect(transfers.length).toBeLessThanOrEqual(Math.max(0, nonZero - 1));

      const settled = computeBalances({
        userIds: ids,
        paid,
        owed,
        settlements: transfers.map((t) => ({ senderId: t.fromUserId, receiverId: t.toUserId, amountMinor: t.amountMinor })),
      });
      expect(settled.every((item) => item.balanceMinor === 0)).toBe(true);
      expect(transfers.every((t) => t.amountMinor > 0)).toBe(true);
    }
  });
});

describe('состояние поездки', () => {
  const dates = { startDate: '2027-06-01', endDate: '2027-06-10' };

  it.each([
    ['2027-05-31', 'upcoming'],
    ['2027-06-01', 'active'],
    ['2027-06-10', 'active'],
    ['2027-06-11', 'finished'],
  ])('%s → %s', (today, phase) => {
    expect(tripPhase({ ...dates, status: 'open' }, today)).toBe(phase);
  });

  it('ручные статусы важнее дат', () => {
    expect(tripPhase({ ...dates, status: 'archived' }, '2027-06-05')).toBe('archived');
    expect(tripPhase({ ...dates, status: 'completed' }, '2027-06-05')).toBe('finished');
  });
});
