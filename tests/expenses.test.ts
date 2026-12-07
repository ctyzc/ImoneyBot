import { describe, expect, it } from 'vitest';
import type { Expense } from '../shared/types';
import { addExpense, createTrip, expenseBody, idempotencyKey, joinTrip, login, request, testEnv, type TestUser } from './helpers';

async function pair() {
  const alice = await login('Алиса');
  const bob = await login('Боб');
  const trip = await createTrip(alice);
  await joinTrip(alice, trip.id, bob);
  return { alice, bob, trip };
}

async function balanceOf(user: TestUser, tripId: string, userId: string): Promise<number> {
  const { body } = await request(`/api/trips/${tripId}/summary`, { token: user.token });
  return body.balances.find((item: { userId: string }) => item.userId === userId).balanceMinor;
}

describe('добавление расходов', () => {
  it('50/50 по умолчанию для двух участников', async () => {
    const { alice, bob, trip } = await pair();
    const res = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 10001));
    expect(res.status).toBe(201);
    expect(res.body.splits.map((split) => split.amountMinor).sort()).toEqual([5000, 5001]);
    expect(res.body.splits.reduce((sum, split) => sum + split.amountMinor, 0)).toBe(10001);
  });

  it('сервер сам считает доли и игнорирует лишние поля клиента', async () => {
    const { alice, bob, trip } = await pair();
    const res = await addExpense(alice, trip.id, {
      ...expenseBody(alice.me.id, [alice.me.id, bob.me.id], 1000),
      splits: [{ userId: alice.me.id, amountMinor: 1 }],
      totalSpentMinor: 0,
      id: 'attacker-id',
      createdBy: bob.me.id,
    });
    expect(res.status).toBe(201);
    expect(res.body.splits.map((split) => split.amountMinor)).toEqual([500, 500]);
    expect(res.body.id).not.toBe('attacker-id');
    expect(res.body.createdBy).toBe(alice.me.id);
  });

  it('по процентам и суммам', async () => {
    const { alice, bob, trip } = await pair();
    const percent = await addExpense(alice, trip.id, {
      ...expenseBody(alice.me.id, [], 1000),
      split: {
        method: 'percent',
        shares: [
          { userId: alice.me.id, percentBp: 7000 },
          { userId: bob.me.id, percentBp: 3000 },
        ],
      },
    });
    expect(percent.status).toBe(201);
    expect(percent.body.splits.find((s) => s.userId === alice.me.id)).toEqual({ userId: alice.me.id, amountMinor: 700, percentBp: 7000 });

    const exact = await addExpense(alice, trip.id, {
      ...expenseBody(alice.me.id, [], 1000),
      split: {
        method: 'exact',
        shares: [
          { userId: alice.me.id, amountMinor: 250 },
          { userId: bob.me.id, amountMinor: 750 },
        ],
      },
    });
    expect(exact.status).toBe(201);
    expect(exact.body.splits.find((s) => s.userId === bob.me.id)!.amountMinor).toBe(750);
  });

  it.each([
    ['несходящиеся суммы', { amountMinor: 1000, split: { method: 'exact', shares: 'SHARES_999' } }, 'SPLIT_EXACT_SUM_MISMATCH'],
    ['проценты не 100', { amountMinor: 1000, split: { method: 'percent', shares: 'PCT_99' } }, 'SPLIT_PERCENT_SUM_MISMATCH'],
  ])('отклоняет: %s, не оставляя записей', async (_name, overrides, code) => {
    const { alice, bob, trip } = await pair();
    const shares =
      overrides.split.shares === 'SHARES_999'
        ? [
            { userId: alice.me.id, amountMinor: 500 },
            { userId: bob.me.id, amountMinor: 499 },
          ]
        : [
            { userId: alice.me.id, percentBp: 5000 },
            { userId: bob.me.id, percentBp: 4900 },
          ];
    const res = await addExpense(alice, trip.id, {
      ...expenseBody(alice.me.id, [], overrides.amountMinor),
      split: { method: overrides.split.method, shares },
    });
    expect(res.status).toBe(400);
    expect((res.body as any).error.code).toBe(code);
    const list = await request(`/api/trips/${trip.id}/expenses`, { token: alice.token });
    expect(list.body.total).toBe(0);
  });

  it.each([
    [{ amountMinor: 0 }],
    [{ amountMinor: -500 }],
    [{ amountMinor: 10.5 }],
    [{ amountMinor: 200_000_000_000 }],
    [{ title: '' }],
    [{ category: 'crypto' }],
    [{ expenseDate: '2027-13-01' }],
    [{ expenseTime: '25:00' }],
  ])('валидация отклоняет %j', async (overrides) => {
    const { alice, trip } = await pair();
    const res = await addExpense(alice, trip.id, { ...expenseBody(alice.me.id, [alice.me.id], 100), ...overrides });
    expect(res.status).toBe(400);
  });

  it('плательщик и участники обязаны быть в поездке', async () => {
    const { alice, trip } = await pair();
    const stranger = await login('Чужой');
    const badPayer = await addExpense(alice, trip.id, expenseBody(stranger.me.id, [alice.me.id], 100));
    expect(badPayer.status).toBe(400);
    const badSplit = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, stranger.me.id], 100));
    expect(badSplit.status).toBe(400);
  });

  it('запрос без ключа идемпотентности отклоняется', async () => {
    const { alice, trip } = await pair();
    const res = await request(`/api/trips/${trip.id}/expenses`, {
      method: 'POST',
      token: alice.token,
      body: expenseBody(alice.me.id, [alice.me.id], 100),
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});

describe('повторные запросы', () => {
  it('повтор с тем же ключом возвращает тот же расход и не дублирует его', async () => {
    const { alice, bob, trip } = await pair();
    const key = idempotencyKey();
    const body = expenseBody(alice.me.id, [alice.me.id, bob.me.id], 1000);
    const first = await addExpense(alice, trip.id, body, key);
    const second = await addExpense(alice, trip.id, body, key);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);
    expect(second.headers.get('Idempotency-Replayed')).toBe('true');

    const summary = await request(`/api/trips/${trip.id}/summary`, { token: alice.token });
    expect(summary.body.totalSpentMinor).toBe(1000);
  });

  it('параллельная отправка одного запроса создаёт ровно один расход', async () => {
    const { alice, bob, trip } = await pair();
    const key = idempotencyKey();
    const body = expenseBody(alice.me.id, [alice.me.id, bob.me.id], 1000);
    const results = await Promise.all(Array.from({ length: 5 }, () => addExpense(alice, trip.id, body, key)));

    expect(results.every((res) => res.status === 201)).toBe(true);
    expect(new Set(results.map((res) => res.body.id)).size).toBe(1);

    const count = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM expenses WHERE trip_id = ?').bind(trip.id).first<{ n: number }>();
    expect(count!.n).toBe(1);
    const splits = await testEnv.DB.prepare(
      'SELECT COUNT(*) AS n FROM expense_splits s JOIN expenses e ON e.id = s.expense_id WHERE e.trip_id = ?',
    )
      .bind(trip.id)
      .first<{ n: number }>();
    expect(splits!.n).toBe(2);
  });

  it('тот же ключ с другим телом отклоняется', async () => {
    const { alice, trip } = await pair();
    const key = idempotencyKey();
    await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id], 1000), key);
    const res = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id], 9999), key);
    expect(res.status).toBe(422);
    expect((res.body as any).error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('ключи разных пользователей независимы', async () => {
    const { alice, bob, trip } = await pair();
    const key = idempotencyKey();
    const first = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id], 1000), key);
    const second = await addExpense(bob, trip.id, expenseBody(alice.me.id, [alice.me.id], 1000), key);
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
  });
});

describe('редактирование и конфликты', () => {
  it('меняет суммы и доли атомарно, повышает версию, пишет журнал', async () => {
    const { alice, bob, trip } = await pair();
    const { body: expense } = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 1000));

    const res = await request<Expense>(`/api/trips/${trip.id}/expenses/${expense.id}`, {
      method: 'PATCH',
      token: bob.token,
      body: { ...expenseBody(bob.me.id, [bob.me.id], 3000, { title: 'Такси', category: 'transport' }), version: expense.version },
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: 'Такси', amountMinor: 3000, version: 2, paidBy: bob.me.id });
    expect(res.body.splits).toEqual([{ userId: bob.me.id, amountMinor: 3000, percentBp: null }]);

    const list = await request(`/api/trips/${trip.id}/expenses`, { token: alice.token });
    expect(list.body.items[0].splits).toEqual([{ userId: bob.me.id, amountMinor: 3000, percentBp: null }]);

    const activity = await request(`/api/trips/${trip.id}/activity`, { token: alice.token });
    const entry = activity.body.items.find((item: { action: string }) => item.action === 'expense.updated');
    expect(entry.actor.id).toBe(bob.me.id);
    expect(entry.details.before.amountMinor).toBe(1000);
    expect(entry.details.amountMinor).toBe(3000);
  });

  it('устаревшая версия даёт 409 и ничего не меняет', async () => {
    const { alice, bob, trip } = await pair();
    const { body: expense } = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 1000));
    const path = `/api/trips/${trip.id}/expenses/${expense.id}`;
    const update = (user: TestUser, amount: number) =>
      request(path, { method: 'PATCH', token: user.token, body: { ...expenseBody(alice.me.id, [alice.me.id], amount), version: 1 } });

    expect((await update(alice, 2000)).status).toBe(200);
    const stale = await update(bob, 3000);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    const list = await request(`/api/trips/${trip.id}/expenses`, { token: alice.token });
    expect(list.body.items[0].amountMinor).toBe(2000);
  });

  it('актуальную версию расхода можно получить для повтора правки, чужой — нет', async () => {
    const { alice, bob, trip } = await pair();
    const { body: expense } = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 1000));
    const path = `/api/trips/${trip.id}/expenses/${expense.id}`;
    const fresh = await request<Expense>(path, { token: bob.token });
    expect(fresh.body).toMatchObject({ id: expense.id, version: 1, amountMinor: 1000 });
    expect(fresh.body.splits).toHaveLength(2);
    const stranger = await login('Чужой');
    expect((await request(path, { token: stranger.token })).status).toBe(403);
  });

  it('из одновременных правок проходит ровно одна, доли не смешиваются', async () => {
    const { alice, bob, trip } = await pair();
    const { body: expense } = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 1000));
    const path = `/api/trips/${trip.id}/expenses/${expense.id}`;

    const results = await Promise.all(
      [2000, 3000, 4000, 5000].map((amount) =>
        request(path, { method: 'PATCH', token: alice.token, body: { ...expenseBody(alice.me.id, [alice.me.id, bob.me.id], amount), version: 1 } }),
      ),
    );
    const succeeded = results.filter((res) => res.status === 200);
    expect(succeeded).toHaveLength(1);
    expect(results.filter((res) => res.status === 409)).toHaveLength(3);

    const summary = await request(`/api/trips/${trip.id}/summary`, { token: alice.token });
    expect(summary.body.totalSpentMinor).toBe(succeeded[0]!.body.amountMinor);
    expect(summary.body.consistent).toBe(true);
    const owed = summary.body.balances.reduce((sum: number, item: { owedMinor: number }) => sum + item.owedMinor, 0);
    expect(owed).toBe(succeeded[0]!.body.amountMinor);
  });

  it('транзакция откатывается целиком при сбое внутри batch', async () => {
    const { alice, bob, trip } = await pair();
    const { body: expense } = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 1000));
    // Бот-защита batch: сломанный внешний ключ на последней доле должен откатить и UPDATE, и DELETE долей.
    const db = testEnv.DB;
    await expect(
      db.batch([
        db.prepare('UPDATE expenses SET amount_minor = 999 WHERE id = ?').bind(expense.id),
        db.prepare('DELETE FROM expense_splits WHERE expense_id = ?').bind(expense.id),
        db
          .prepare('INSERT INTO expense_splits (id, expense_id, user_id, amount_minor) VALUES (?, ?, ?, 999)')
          .bind(crypto.randomUUID(), expense.id, 'no-such-user'),
      ]),
    ).rejects.toThrow();
    const row = await db.prepare('SELECT amount_minor FROM expenses WHERE id = ?').bind(expense.id).first<{ amount_minor: number }>();
    expect(row!.amount_minor).toBe(1000);
    const splits = await db.prepare('SELECT COUNT(*) AS n FROM expense_splits WHERE expense_id = ?').bind(expense.id).first<{ n: number }>();
    expect(splits!.n).toBe(2);
  });
});

describe('удаление расходов', () => {
  it('мягкое удаление убирает из итогов, восстановление возвращает', async () => {
    const { alice, bob, trip } = await pair();
    const { body: expense } = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 1000));
    const path = `/api/trips/${trip.id}/expenses/${expense.id}`;

    expect(await balanceOf(alice, trip.id, bob.me.id)).toBe(-500);

    const removed = await request(path, { method: 'DELETE', token: bob.token, body: { version: 1 } });
    expect(removed.status).toBe(200);

    const summary = await request(`/api/trips/${trip.id}/summary`, { token: alice.token });
    expect(summary.body.totalSpentMinor).toBe(0);
    expect(summary.body.transfers).toEqual([]);

    expect((await request(`/api/trips/${trip.id}/expenses`, { token: alice.token })).body.items).toEqual([]);
    const trash = await request(`/api/trips/${trip.id}/expenses?deleted=1`, { token: alice.token });
    expect(trash.body.items).toHaveLength(1);

    // Запись и доли физически сохранены.
    const row = await testEnv.DB.prepare('SELECT deleted_by FROM expenses WHERE id = ?').bind(expense.id).first<{ deleted_by: string }>();
    expect(row!.deleted_by).toBe(bob.me.id);

    const restored = await request(`${path}/restore`, { method: 'POST', token: alice.token });
    expect(restored.status).toBe(200);
    expect(await balanceOf(alice, trip.id, bob.me.id)).toBe(-500);

    const actions = (await request(`/api/trips/${trip.id}/activity`, { token: alice.token })).body.items.map((i: { action: string }) => i.action);
    expect(actions).toEqual(expect.arrayContaining(['expense.created', 'expense.deleted', 'expense.restored']));
  });

  it('удалённый расход нельзя править, устаревшая версия не удаляет', async () => {
    const { alice, trip } = await pair();
    const { body: expense } = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id], 1000));
    const path = `/api/trips/${trip.id}/expenses/${expense.id}`;
    expect((await request(path, { method: 'DELETE', token: alice.token, body: { version: 99 } })).status).toBe(409);
    await request(path, { method: 'DELETE', token: alice.token, body: { version: 1 } });
    const edit = await request(path, {
      method: 'PATCH',
      token: alice.token,
      body: { ...expenseBody(alice.me.id, [alice.me.id], 5), version: 2 },
    });
    expect(edit.status).toBe(404);
  });
});

describe('список расходов', () => {
  async function seeded() {
    const { alice, bob, trip } = await pair();
    const both = [alice.me.id, bob.me.id];
    await addExpense(alice, trip.id, expenseBody(alice.me.id, both, 1000, { title: 'Паста 100%', category: 'food', expenseDate: '2027-06-01' }));
    await addExpense(bob, trip.id, expenseBody(bob.me.id, [bob.me.id], 5000, { title: 'Отель', category: 'lodging', expenseDate: '2027-06-02' }));
    await addExpense(alice, trip.id, expenseBody(alice.me.id, both, 200, { title: 'Кофе', category: 'food', expenseDate: '2027-06-03' }));
    return { alice, bob, trip };
  }
  const titles = (body: { items: { title: string }[] }) => body.items.map((item) => item.title);

  it('сортировка', async () => {
    const { alice, trip } = await seeded();
    const base = `/api/trips/${trip.id}/expenses`;
    expect(titles((await request(base, { token: alice.token })).body)).toEqual(['Кофе', 'Отель', 'Паста 100%']);
    expect(titles((await request(`${base}?sort=date_asc`, { token: alice.token })).body)).toEqual(['Паста 100%', 'Отель', 'Кофе']);
    expect(titles((await request(`${base}?sort=amount_desc`, { token: alice.token })).body)).toEqual(['Отель', 'Паста 100%', 'Кофе']);
    expect(titles((await request(`${base}?sort=amount_asc`, { token: alice.token })).body)).toEqual(['Кофе', 'Паста 100%', 'Отель']);
  });

  it('фильтры', async () => {
    const { alice, bob, trip } = await seeded();
    const base = `/api/trips/${trip.id}/expenses`;
    const get = async (query: string) => titles((await request(`${base}?${query}`, { token: alice.token })).body);
    expect(await get('category=food')).toEqual(['Кофе', 'Паста 100%']);
    expect(await get(`paidBy=${bob.me.id}`)).toEqual(['Отель']);
    expect(await get(`participant=${alice.me.id}`)).toEqual(['Кофе', 'Паста 100%']);
    expect(await get('from=2027-06-02&to=2027-06-02')).toEqual(['Отель']);
    expect(await get(`q=${encodeURIComponent('Отель')}`)).toEqual(['Отель']);
  });

  it('поиск не зависит от регистра, в том числе для кириллицы, и видит комментарий', async () => {
    const { alice, bob, trip } = await seeded();
    const base = `/api/trips/${trip.id}/expenses`;
    const get = async (q: string) => titles((await request(`${base}?q=${encodeURIComponent(q)}`, { token: alice.token })).body);
    expect(await get('отел')).toEqual(['Отель']);
    expect(await get('ОТЕЛЬ')).toEqual(['Отель']);
    expect(await get('кОфЕ')).toEqual(['Кофе']);

    const { body: added } = await addExpense(bob, trip.id, expenseBody(bob.me.id, [bob.me.id], 100, { title: 'Билеты', description: 'Музей Ватикана' }));
    expect(await get('ватикан')).toEqual(['Билеты']);

    await request(`${base}/${added.id}`, {
      method: 'PATCH',
      token: bob.token,
      body: { ...expenseBody(bob.me.id, [bob.me.id], 100, { title: 'Поезд', description: null }), version: 1 },
    });
    expect(await get('ватикан')).toEqual([]);
    expect(await get('поезд')).toEqual(['Поезд']);
  });

  it('поиск экранирует спецсимволы LIKE и не допускает SQL-инъекций', async () => {
    const { alice, trip } = await seeded();
    const base = `/api/trips/${trip.id}/expenses`;
    const get = async (q: string) => titles((await request(`${base}?q=${encodeURIComponent(q)}`, { token: alice.token })).body);
    expect(await get('%')).toEqual(['Паста 100%']);
    expect(await get('_')).toEqual([]);
    expect(await get(`' OR 1=1 --`)).toEqual([]);
    const count = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM expenses WHERE trip_id = ?').bind(trip.id).first<{ n: number }>();
    expect(count!.n).toBe(3);
  });

  it('пагинация', async () => {
    const { alice, trip } = await seeded();
    const base = `/api/trips/${trip.id}/expenses`;
    const first = await request(`${base}?limit=2`, { token: alice.token });
    expect(first.body.items).toHaveLength(2);
    expect(first.body.total).toBe(3);
    expect(first.body.nextOffset).toBe(2);
    const second = await request(`${base}?limit=2&offset=2`, { token: alice.token });
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextOffset).toBeNull();
    expect((await request(`${base}?limit=1000`, { token: alice.token })).status).toBe(400);
  });
});

describe('синхронизация через revision (сценарий E)', () => {
  it('каждое изменение повышает revision, чтение — нет', async () => {
    const { alice, bob, trip } = await pair();
    const revision = async () => (await request(`/api/trips/${trip.id}/revision`, { token: alice.token })).body.revision;

    const start = await revision();
    await request(`/api/trips/${trip.id}/summary`, { token: alice.token });
    await request(`/api/trips/${trip.id}/expenses`, { token: bob.token });
    expect(await revision()).toBe(start);

    const { body: expense } = await addExpense(bob, trip.id, expenseBody(bob.me.id, [alice.me.id, bob.me.id], 2500));
    const afterAdd = await revision();
    expect(afterAdd).toBeGreaterThan(start);

    await request(`/api/trips/${trip.id}/expenses/${expense.id}`, { method: 'DELETE', token: bob.token, body: { version: 1 } });
    expect(await revision()).toBeGreaterThan(afterAdd);
  });

  it('второй участник видит расход первого без дополнительных действий', async () => {
    const { alice, bob, trip } = await pair();
    await addExpense(bob, trip.id, expenseBody(bob.me.id, [alice.me.id, bob.me.id], 2500, { title: 'Мороженое' }));
    const list = await request(`/api/trips/${trip.id}/expenses`, { token: alice.token });
    expect(list.body.items[0].title).toBe('Мороженое');
    const summary = await request(`/api/trips/${trip.id}/summary`, { token: alice.token });
    expect(summary.body.totalSpentMinor).toBe(2500);
  });

  it('/api/sync меняется при изменении поездки и личных событиях', async () => {
    const { alice, bob, trip } = await pair();
    const sync = async () => (await request('/api/sync', { token: alice.token })).body;
    const start = await sync();
    await addExpense(bob, trip.id, expenseBody(bob.me.id, [bob.me.id], 100));
    const afterExpense = await sync();
    expect(afterExpense.trips).not.toBe(start.trips);

    await request('/api/friends/requests', { method: 'POST', token: bob.token, body: { userId: alice.me.id } });
    const afterRequest = await sync();
    expect(afterRequest.personal).toBeGreaterThan(afterExpense.personal);
  });
});
