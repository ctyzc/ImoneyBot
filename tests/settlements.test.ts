import { describe, expect, it } from 'vitest';
import { addExpense, createTrip, expenseBody, idempotencyKey, joinTrip, login, request, type TestUser } from './helpers';

async function settle(actor: TestUser, tripId: string, senderId: string, receiverId: string, amountMinor: number, key = idempotencyKey()) {
  return request(`/api/trips/${tripId}/settlements`, {
    method: 'POST',
    token: actor.token,
    headers: { 'Idempotency-Key': key },
    body: { senderId, receiverId, amountMinor, settlementDate: '2027-06-05' },
  });
}

const balanceMap = (summary: { balances: { userId: string; balanceMinor: number }[] }) =>
  Object.fromEntries(summary.balances.map((item) => [item.userId, item.balanceMinor]));

describe('сценарий D: два участника', () => {
  it('отель 200, ресторан 60, бюджет 1000, перевод 70', async () => {
    const alex = await login('Алексей');
    const maria = await login('Мария');
    const trip = await createTrip(alex);
    await joinTrip(alex, trip.id, maria);
    const both = [alex.me.id, maria.me.id];

    await addExpense(alex, trip.id, expenseBody(alex.me.id, both, 20000, { title: 'Отель', category: 'lodging' }));
    await addExpense(maria, trip.id, expenseBody(maria.me.id, both, 6000, { title: 'Ресторан', category: 'food' }));

    const { body: summary } = await request(`/api/trips/${trip.id}/summary`, { token: alex.token });
    expect(summary.totalSpentMinor).toBe(26000);
    expect(summary.remainingMinor).toBe(74000);
    expect(summary.budgetUsedBp).toBe(2600);
    expect(summary.overBudget).toBe(false);

    const alexRow = summary.balances.find((b: { userId: string }) => b.userId === alex.me.id);
    const mariaRow = summary.balances.find((b: { userId: string }) => b.userId === maria.me.id);
    expect(alexRow).toMatchObject({ paidMinor: 20000, owedMinor: 13000, balanceMinor: 7000 });
    expect(mariaRow).toMatchObject({ paidMinor: 6000, owedMinor: 13000, balanceMinor: -7000 });
    expect(summary.transfers).toEqual([{ fromUserId: maria.me.id, toUserId: alex.me.id, amountMinor: 7000 }]);
    expect(summary.categories.map((c: { category: string; amountMinor: number }) => [c.category, c.amountMinor])).toEqual([
      ['lodging', 20000],
      ['food', 6000],
    ]);

    // Мария отмечает перевод: пока Алексей не подтвердил, балансы не меняются.
    const { body: pending, status } = await settle(maria, trip.id, maria.me.id, alex.me.id, 7000);
    expect(status).toBe(201);
    expect(pending.status).toBe('pending');
    const before = await request(`/api/trips/${trip.id}/summary`, { token: alex.token });
    expect(balanceMap(before.body)[maria.me.id]).toBe(-7000);

    const confirmed = await request(`/api/trips/${trip.id}/settlements/${pending.id}/confirm`, { method: 'POST', token: alex.token });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body).toMatchObject({ status: 'confirmed', confirmedBy: alex.me.id });

    const { body: after } = await request(`/api/trips/${trip.id}/summary`, { token: maria.token });
    expect(balanceMap(after)).toEqual({ [alex.me.id]: 0, [maria.me.id]: 0 });
    expect(after.transfers).toEqual([]);
    // Перевод не является расходом.
    expect(after.totalSpentMinor).toBe(26000);
    expect(after.remainingMinor).toBe(74000);
  });

  it('превышение бюджета предупреждает, но не блокирует', async () => {
    const alex = await login('Алексей');
    const trip = await createTrip(alex, { budgetMinor: 1000 });
    expect((await addExpense(alex, trip.id, expenseBody(alex.me.id, [alex.me.id], 1500))).status).toBe(201);
    const { body } = await request(`/api/trips/${trip.id}/summary`, { token: alex.token });
    expect(body).toMatchObject({ overBudget: true, remainingMinor: -500, budgetUsedBp: 15000 });
    expect((await addExpense(alex, trip.id, expenseBody(alex.me.id, [alex.me.id], 1))).status).toBe(201);
  });
});

describe('сценарий F: четыре участника', () => {
  it('разные оплаты и частичные деления сходятся', async () => {
    const [a, b, c, d] = await Promise.all([login('А'), login('Б'), login('В'), login('Г')]);
    const trip = await createTrip(a);
    for (const user of [b, c, d]) await joinTrip(a, trip.id, user);
    const all = [a, b, c, d].map((user) => user.me.id);

    // Отель 400 на всех — платит А.
    await addExpense(a, trip.id, expenseBody(a.me.id, all, 40000));
    // Ресторан 90 только А и Б — платит Б.
    await addExpense(b, trip.id, expenseBody(b.me.id, [a.me.id, b.me.id], 9000, { split: { method: 'selected', participants: [a.me.id, b.me.id] } }));
    // Такси 100,01 на всех — платит В: появляется остаток.
    await addExpense(c, trip.id, expenseBody(c.me.id, all, 10001));
    // Музей 60: Г и В по 30, платит Г точными суммами.
    await addExpense(d, trip.id, {
      ...expenseBody(d.me.id, [], 6000),
      split: {
        method: 'exact',
        shares: [
          { userId: c.me.id, amountMinor: 3000 },
          { userId: d.me.id, amountMinor: 3000 },
        ],
      },
    });

    const { body } = await request(`/api/trips/${trip.id}/summary`, { token: d.token });
    expect(body.consistent).toBe(true);
    expect(body.totalSpentMinor).toBe(40000 + 9000 + 10001 + 6000);

    const row = (user: TestUser) => body.balances.find((item: { userId: string }) => item.userId === user.me.id);
    expect(row(a).paidMinor).toBe(40000);
    expect(row(b).paidMinor).toBe(9000);
    expect(row(c).paidMinor).toBe(10001);
    expect(row(d).paidMinor).toBe(6000);

    const owedTotal = [a, b, c, d].reduce((sum, user) => sum + row(user).owedMinor, 0);
    expect(owedTotal).toBe(body.totalSpentMinor);
    const balanceTotal = [a, b, c, d].reduce((sum, user) => sum + row(user).balanceMinor, 0);
    expect(balanceTotal).toBe(0);

    expect(body.transfers.length).toBeLessThanOrEqual(3);

    // Выполняем все предложенные переводы: все балансы становятся нулевыми, итог не меняется.
    for (const transfer of body.transfers as { fromUserId: string; toUserId: string; amountMinor: number }[]) {
      const receiver = [a, b, c, d].find((user) => user.me.id === transfer.toUserId)!;
      const res = await settle(receiver, trip.id, transfer.fromUserId, transfer.toUserId, transfer.amountMinor);
      expect(res.body.status).toBe('confirmed');
    }
    const { body: final } = await request(`/api/trips/${trip.id}/summary`, { token: a.token });
    expect(final.balances.every((item: { balanceMinor: number }) => item.balanceMinor === 0)).toBe(true);
    expect(final.transfers).toEqual([]);
    expect(final.totalSpentMinor).toBe(body.totalSpentMinor);
  });
});

describe('подтверждение переводов', () => {
  async function setup() {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const carol = await login('Кэрол');
    const trip = await createTrip(alice);
    await joinTrip(alice, trip.id, bob);
    await joinTrip(alice, trip.id, carol);
    const all = [alice.me.id, bob.me.id, carol.me.id];
    await addExpense(alice, trip.id, expenseBody(alice.me.id, all, 3000));
    return { alice, bob, carol, trip };
  }

  it('подтвердить может только получатель, отправитель не может закрыть свой долг сам', async () => {
    const { alice, bob, carol, trip } = await setup();
    const { body: pending } = await settle(bob, trip.id, bob.me.id, alice.me.id, 1000);
    const confirm = (user: TestUser) =>
      request(`/api/trips/${trip.id}/settlements/${pending.id}/confirm`, { method: 'POST', token: user.token });

    expect((await confirm(bob)).status).toBe(403);
    expect((await confirm(carol)).status).toBe(403);
    expect((await request(`/api/trips/${trip.id}/summary`, { token: alice.token })).body.balances.find((b: any) => b.userId === bob.me.id).balanceMinor).toBe(-1000);

    expect((await confirm(alice)).status).toBe(200);
    // Повторное подтверждение безопасно и не считает перевод дважды.
    expect((await confirm(alice)).status).toBe(200);
    const { body } = await request(`/api/trips/${trip.id}/summary`, { token: alice.token });
    expect(body.balances.find((b: any) => b.userId === bob.me.id).balanceMinor).toBe(0);
  });

  it('третий участник не может отметить чужой долг погашенным', async () => {
    const { alice, bob, carol, trip } = await setup();
    const { body } = await settle(carol, trip.id, bob.me.id, alice.me.id, 1000);
    expect(body.status).toBe('pending');
    const summary = await request(`/api/trips/${trip.id}/summary`, { token: alice.token });
    expect(summary.body.balances.find((b: any) => b.userId === bob.me.id).balanceMinor).toBe(-1000);
  });

  it('запись получателем подтверждена сразу', async () => {
    const { alice, bob, trip } = await setup();
    const { body } = await settle(alice, trip.id, bob.me.id, alice.me.id, 1000);
    expect(body).toMatchObject({ status: 'confirmed', confirmedBy: alice.me.id });
  });

  it('отклонённый перевод не влияет на баланс и не подтверждается', async () => {
    const { alice, bob, carol, trip } = await setup();
    const { body: pending } = await settle(bob, trip.id, bob.me.id, alice.me.id, 1000);
    expect((await request(`/api/trips/${trip.id}/settlements/${pending.id}/reject`, { method: 'POST', token: carol.token })).status).toBe(403);
    expect((await request(`/api/trips/${trip.id}/settlements/${pending.id}/reject`, { method: 'POST', token: alice.token })).status).toBe(200);
    expect((await request(`/api/trips/${trip.id}/settlements/${pending.id}/confirm`, { method: 'POST', token: alice.token })).status).toBe(409);
    const summary = await request(`/api/trips/${trip.id}/summary`, { token: alice.token });
    expect(summary.body.balances.find((b: any) => b.userId === bob.me.id).balanceMinor).toBe(-1000);
    expect(summary.body.settlements).toEqual([]);
  });

  it('отмена: подтверждённый перевод может отменить только получатель', async () => {
    const { alice, bob, trip } = await setup();
    const { body } = await settle(alice, trip.id, bob.me.id, alice.me.id, 1000);
    const path = `/api/trips/${trip.id}/settlements/${body.id}`;
    expect((await request(path, { method: 'DELETE', token: bob.token })).status).toBe(403);
    expect((await request(path, { method: 'DELETE', token: alice.token })).status).toBe(200);
    const summary = await request(`/api/trips/${trip.id}/summary`, { token: alice.token });
    expect(summary.body.balances.find((b: any) => b.userId === bob.me.id).balanceMinor).toBe(-1000);
  });

  it('повтор с тем же ключом не создаёт второй перевод, параллельно — тоже', async () => {
    const { alice, bob, trip } = await setup();
    const key = idempotencyKey();
    const results = await Promise.all(Array.from({ length: 4 }, () => settle(alice, trip.id, bob.me.id, alice.me.id, 1000, key)));
    expect(new Set(results.map((res) => res.body.id)).size).toBe(1);
    const summary = await request(`/api/trips/${trip.id}/summary`, { token: alice.token });
    expect(summary.body.balances.find((b: any) => b.userId === bob.me.id).balanceMinor).toBe(0);
  });

  it.each([
    ['ноль', 0],
    ['отрицательная сумма', -100],
    ['дробная сумма', 0.5],
  ])('валидация: %s', async (_name, amount) => {
    const { alice, bob, trip } = await setup();
    expect((await settle(alice, trip.id, bob.me.id, alice.me.id, amount)).status).toBe(400);
  });

  it('нельзя перевести самому себе и постороннему', async () => {
    const { alice, trip } = await setup();
    const stranger = await login('Чужой');
    expect((await settle(alice, trip.id, alice.me.id, alice.me.id, 100)).status).toBe(400);
    const res = await settle(alice, trip.id, alice.me.id, stranger.me.id, 100);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('NOT_TRIP_MEMBER');
  });
});

describe('экспорт', () => {
  it('CSV и JSON содержат расходы, доли и компенсации', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const trip = await createTrip(alice);
    await joinTrip(alice, trip.id, bob);
    await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 1001, { title: '=HYPERLINK("x"), паста' }));
    await settle(alice, trip.id, bob.me.id, alice.me.id, 500);

    const download = async (format: string) => {
      const link = await request(`/api/trips/${trip.id}/export-link?format=${format}`, { method: 'POST', token: alice.token });
      const url = new URL(link.body.url);
      return request(url.pathname + url.search);
    };

    const json = await download('json');
    expect(json.status).toBe(200);
    expect(json.headers.get('Content-Disposition')).toContain('attachment');
    expect(json.headers.get('Access-Control-Allow-Origin')).toBe('https://web.telegram.org');
    expect(json.body.expenses[0].amount_minor).toBe(1001);
    expect(json.body.expenses[0].splits).toHaveLength(2);
    expect(json.body.settlements).toHaveLength(1);

    const csv = await download('csv');
    expect(csv.status).toBe(200);
    expect(csv.headers.get('Content-Type')).toContain('text/csv');
    const text = csv.body as unknown as string;
    expect(text).toContain('10.01');
    expect(text).toContain('Доли');
    expect(text).toContain('Компенсации');
    // Формула экранирована и не исполнится в Excel; кавычки и запятая корректно обёрнуты.
    expect(text).toContain(`"'=HYPERLINK(""x""), паста"`);
  });
});
