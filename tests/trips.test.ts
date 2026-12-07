import { describe, expect, it } from 'vitest';
import { addExpense, createTrip, expenseBody, idempotencyKey, joinTrip, login, request, testEnv } from './helpers';

describe('поездки', () => {
  it('создание: создатель становится участником', async () => {
    const alice = await login('Алиса');
    const trip = await createTrip(alice);
    expect(trip).toMatchObject({ title: 'Италия 2027', currency: 'EUR', budgetMinor: 100_000, status: 'open' });
    const details = await request(`/api/trips/${trip.id}`, { token: alice.token });
    expect(details.body.members.map((m: { id: string }) => m.id)).toEqual([alice.me.id]);
  });

  it('работает без бюджета', async () => {
    const alice = await login('Алиса');
    const trip = await createTrip(alice, { budgetMinor: null });
    expect(trip.budgetMinor).toBeNull();
    await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id], 5000));
    const summary = await request(`/api/trips/${trip.id}/summary`, { token: alice.token });
    expect(summary.body).toMatchObject({
      totalSpentMinor: 5000,
      budgetMinor: null,
      remainingMinor: null,
      budgetUsedBp: null,
      overBudget: false,
    });
  });

  it.each([
    [{ title: '' }],
    [{ title: 'x'.repeat(81) }],
    [{ startDate: '2027-06-20', endDate: '2027-06-10' }],
    [{ startDate: '2027-02-30' }],
    [{ currency: 'BTC' }],
    [{ budgetMinor: -1 }],
    [{ budgetMinor: 10.5 }],
  ])('отклоняет некорректные данные: %j', async (overrides) => {
    const alice = await login('Алиса');
    const res = await request('/api/trips', {
      method: 'POST',
      token: alice.token,
      headers: { 'Idempotency-Key': idempotencyKey() },
      body: { title: 'T', destination: 'D', startDate: '2027-06-01', endDate: '2027-06-10', currency: 'EUR', ...overrides },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('создаёт поездку без указанного места', async () => {
    const alice = await login('Алиса');
    const res = await request('/api/trips', {
      method: 'POST',
      token: alice.token,
      headers: { 'Idempotency-Key': idempotencyKey() },
      body: { title: 'T', destination: '', startDate: '2027-06-01', endDate: '2027-06-10', currency: 'EUR' },
    });
    expect(res.status).toBe(201);
    expect(res.body.trip.destination).toBe('');
  });

  it('повтор создания с тем же ключом не создаёт вторую поездку', async () => {
    const alice = await login('Алиса');
    const key = idempotencyKey();
    const body = { title: 'Один раз', destination: 'D', startDate: '2027-06-01', endDate: '2027-06-10', currency: 'USD' };
    const first = await request('/api/trips', { method: 'POST', token: alice.token, headers: { 'Idempotency-Key': key }, body });
    const second = await request('/api/trips', { method: 'POST', token: alice.token, headers: { 'Idempotency-Key': key }, body });
    expect(second.body.trip.id).toBe(first.body.trip.id);
    const list = await request('/api/trips', { token: alice.token });
    expect(list.body.trips).toHaveLength(1);
  });

  it('список показывает только свои поездки, с участниками и суммой', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const trip = await createTrip(alice);
    await joinTrip(alice, trip.id, bob);
    await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 3000));
    await createTrip(bob, { title: 'Только Боб' });

    const list = await request('/api/trips', { token: alice.token });
    expect(list.body.trips).toHaveLength(1);
    expect(list.body.trips[0].totalSpentMinor).toBe(3000);
    expect(list.body.trips[0].members).toHaveLength(2);
  });

  it('любой участник может менять поездку; изменения в журнале с автором', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const trip = await createTrip(alice);
    await joinTrip(alice, trip.id, bob);

    const updated = await request(`/api/trips/${trip.id}`, {
      method: 'PATCH',
      token: bob.token,
      body: { version: trip.version, title: 'Новое название', budgetMinor: 200_000 },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.trip).toMatchObject({ title: 'Новое название', budgetMinor: 200_000, version: 2 });

    const activity = await request(`/api/trips/${trip.id}/activity`, { token: alice.token });
    const entry = activity.body.items.find((item: { action: string }) => item.action === 'trip.updated');
    expect(entry.actor.id).toBe(bob.me.id);
    expect(entry.details.changes.budgetMinor).toEqual({ from: 100_000, to: 200_000 });
  });

  it('одновременное редактирование поездки даёт 409', async () => {
    const alice = await login('Алиса');
    const trip = await createTrip(alice);
    await request(`/api/trips/${trip.id}`, { method: 'PATCH', token: alice.token, body: { version: 1, title: 'A' } });
    const stale = await request(`/api/trips/${trip.id}`, { method: 'PATCH', token: alice.token, body: { version: 1, title: 'B' } });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
  });

  it('изменение расходов не мешает правке бюджета: версии независимы', async () => {
    const alice = await login('Алиса');
    const trip = await createTrip(alice);
    await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id], 100));
    const res = await request(`/api/trips/${trip.id}`, { method: 'PATCH', token: alice.token, body: { version: 1, budgetMinor: 5 } });
    expect(res.status).toBe(200);
  });

  it('удалить поездку может только создатель и только с подтверждением', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const trip = await createTrip(alice);
    await joinTrip(alice, trip.id, bob);

    const notCreator = await request(`/api/trips/${trip.id}`, { method: 'DELETE', token: bob.token, body: { confirmTitle: trip.title } });
    expect(notCreator.status).toBe(403);

    const wrongTitle = await request(`/api/trips/${trip.id}`, { method: 'DELETE', token: alice.token, body: { confirmTitle: 'нет' } });
    expect(wrongTitle.status).toBe(400);
    expect(wrongTitle.body.error.code).toBe('CONFIRMATION_MISMATCH');

    const ok = await request(`/api/trips/${trip.id}`, { method: 'DELETE', token: alice.token, body: { confirmTitle: trip.title } });
    expect(ok.status).toBe(200);
    expect((await request(`/api/trips/${trip.id}`, { token: alice.token })).status).toBe(403);
    expect((await request(`/api/trips/${trip.id}/expenses`, { token: bob.token })).status).toBe(403);
  });

  it('архивирование сохраняет данные и запрещает новые расходы', async () => {
    const alice = await login('Алиса');
    const trip = await createTrip(alice);
    await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id], 700));

    const archived = await request(`/api/trips/${trip.id}`, { method: 'PATCH', token: alice.token, body: { version: 1, status: 'archived' } });
    expect(archived.body.trip.status).toBe('archived');

    expect((await request(`/api/trips/${trip.id}/expenses`, { token: alice.token })).body.items).toHaveLength(1);
    expect((await request(`/api/trips/${trip.id}/summary`, { token: alice.token })).body.totalSpentMinor).toBe(700);

    const blocked = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id], 100));
    expect(blocked.status).toBe(403);

    await request(`/api/trips/${trip.id}`, { method: 'PATCH', token: alice.token, body: { version: 2, status: 'open' } });
    expect((await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id], 100))).status).toBe(201);
  });
});

describe('приглашения в поездку', () => {
  it('предпросмотр не раскрывает финансы, вступление открывает доступ', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const trip = await createTrip(alice);
    await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id], 12345));

    const link = await request(`/api/trips/${trip.id}/invites`, { method: 'POST', token: alice.token, body: {} });
    expect(link.body.url).toMatch(/startapp=trip_[A-Za-z0-9_-]+$/);
    const token = link.body.url.split('trip_')[1];

    const preview = await request(`/api/invites/${token}`, { token: bob.token });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ title: trip.title, alreadyMember: false, tripId: null });
    expect(preview.body.inviter.id).toBe(alice.me.id);
    const serialized = JSON.stringify(preview.body);
    expect(serialized).not.toContain('12345');
    expect(serialized).not.toContain('budget');
    expect(serialized).not.toContain(trip.id);

    // Просмотр ссылки доступа не даёт.
    expect((await request(`/api/trips/${trip.id}/summary`, { token: bob.token })).status).toBe(403);

    const accepted = await request(`/api/invites/${token}/accept`, { method: 'POST', token: bob.token });
    expect(accepted.body).toEqual({ tripId: trip.id, alreadyMember: false });
    expect((await request(`/api/trips/${trip.id}/summary`, { token: bob.token })).status).toBe(200);

    const repeated = await request(`/api/invites/${token}/accept`, { method: 'POST', token: bob.token });
    expect(repeated.body.alreadyMember).toBe(true);
  });

  it('просроченная ссылка не работает', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const trip = await createTrip(alice);
    const link = await request(`/api/trips/${trip.id}/invites`, { method: 'POST', token: alice.token, body: {} });
    const token = link.body.url.split('trip_')[1];
    await testEnv.DB.prepare('UPDATE trip_invites SET expires_at = 1 WHERE trip_id = ?').bind(trip.id).run();
    expect((await request(`/api/invites/${token}`, { token: bob.token })).status).toBe(410);
    expect((await request(`/api/invites/${token}/accept`, { method: 'POST', token: bob.token })).status).toBe(410);
    expect((await request(`/api/trips/${trip.id}`, { token: bob.token })).status).toBe(403);
  });

  it('ссылка на удалённую поездку не работает', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const trip = await createTrip(alice);
    const link = await request(`/api/trips/${trip.id}/invites`, { method: 'POST', token: alice.token, body: {} });
    const token = link.body.url.split('trip_')[1];
    await request(`/api/trips/${trip.id}`, { method: 'DELETE', token: alice.token, body: { confirmTitle: trip.title } });
    expect((await request(`/api/invites/${token}/accept`, { method: 'POST', token: bob.token })).status).toBe(410);
  });

  it('чужой не может создать приглашение', async () => {
    const alice = await login('Алиса');
    const mallory = await login('Мэллори');
    const trip = await createTrip(alice);
    expect((await request(`/api/trips/${trip.id}/invites`, { method: 'POST', token: mallory.token, body: {} })).status).toBe(403);
  });

  it('прямое приглашение нельзя принять за другого', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const mallory = await login('Мэллори');
    const sent = await request('/api/friends/requests', { method: 'POST', token: alice.token, body: { userId: bob.me.id } });
    await request(`/api/friends/requests/${sent.body.id}/accept`, { method: 'POST', token: bob.token });
    const trip = await createTrip(alice);
    await request(`/api/trips/${trip.id}/invites`, { method: 'POST', token: alice.token, body: { userId: bob.me.id } });
    const { body } = await request('/api/trip-invites/pending', { token: bob.token });
    const stolen = await request(`/api/trip-invites/${body.invites[0].id}/accept`, { method: 'POST', token: mallory.token });
    expect(stolen.status).toBe(410);
    expect((await request(`/api/trips/${trip.id}`, { token: mallory.token })).status).toBe(403);
  });
});

describe('выход из поездки', () => {
  it('нельзя выйти с ненулевым балансом; история сохраняется после выхода', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const trip = await createTrip(alice);
    await joinTrip(alice, trip.id, bob);
    await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 1000));

    const blocked = await request(`/api/trips/${trip.id}/leave`, { method: 'POST', token: bob.token });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('BALANCE_NOT_ZERO');

    await request(`/api/trips/${trip.id}/settlements`, {
      method: 'POST',
      token: alice.token,
      headers: { 'Idempotency-Key': idempotencyKey() },
      body: { senderId: bob.me.id, receiverId: alice.me.id, amountMinor: 500, settlementDate: '2027-06-03' },
    });

    expect((await request(`/api/trips/${trip.id}/leave`, { method: 'POST', token: bob.token })).status).toBe(200);
    expect((await request(`/api/trips/${trip.id}/expenses`, { token: bob.token })).status).toBe(403);

    const details = await request(`/api/trips/${trip.id}`, { token: alice.token });
    const former = details.body.members.find((m: { id: string }) => m.id === bob.me.id);
    expect(former.leftAt).not.toBeNull();

    const summary = await request(`/api/trips/${trip.id}/summary`, { token: alice.token });
    expect(summary.body.consistent).toBe(true);
    expect(summary.body.totalSpentMinor).toBe(1000);
    expect(summary.body.balances.find((b: { userId: string }) => b.userId === bob.me.id).owedMinor).toBe(500);

    // Новый расход на бывшего участника запрещён.
    const invalid = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 100));
    expect(invalid.status).toBe(400);
    expect((invalid.body as unknown as { error: { code: string } }).error.code).toBe('NOT_TRIP_MEMBER');
  });

  it('последний участник выйти не может; создатель передаёт право удаления', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const trip = await createTrip(alice);
    const alone = await request(`/api/trips/${trip.id}/leave`, { method: 'POST', token: alice.token });
    expect(alone.body.error.code).toBe('LAST_MEMBER');

    await joinTrip(alice, trip.id, bob);
    expect((await request(`/api/trips/${trip.id}/leave`, { method: 'POST', token: alice.token })).status).toBe(200);
    const details = await request(`/api/trips/${trip.id}`, { token: bob.token });
    expect(details.body.trip.creatorId).toBe(bob.me.id);
  });

  it('вернувшийся участник снова получает доступ одной записью', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const trip = await createTrip(alice);
    await joinTrip(alice, trip.id, bob);
    await request(`/api/trips/${trip.id}/leave`, { method: 'POST', token: bob.token });
    await joinTrip(alice, trip.id, bob);
    const details = await request(`/api/trips/${trip.id}`, { token: bob.token });
    expect(details.status).toBe(200);
    expect(details.body.members.filter((m: { id: string }) => m.id === bob.me.id)).toHaveLength(1);
  });
});

describe('изоляция доступа (сценарий G)', () => {
  it('посторонний не получает ни одного маршрута чужой поездки', async () => {
    const alice = await login('Алиса');
    const mallory = await login('Мэллори');
    const trip = await createTrip(alice);
    const { body: expense } = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id], 500));

    const base = `/api/trips/${trip.id}`;
    const attempts: [string, string, unknown?][] = [
      ['GET', base],
      ['GET', `${base}/members`],
      ['GET', `${base}/revision`],
      ['GET', `${base}/summary`],
      ['GET', `${base}/balances`],
      ['GET', `${base}/activity`],
      ['GET', `${base}/expenses`],
      ['PATCH', base, { version: 1, title: 'Взлом' }],
      ['DELETE', base, { confirmTitle: trip.title }],
      ['POST', `${base}/leave`],
      ['POST', `${base}/invites`, {}],
      ['POST', `${base}/export-link?format=json`],
      ['PATCH', `${base}/expenses/${expense.id}`, { ...expenseBody(mallory.me.id, [mallory.me.id], 1), version: 1 }],
      ['DELETE', `${base}/expenses/${expense.id}`, { version: 1 }],
      ['POST', `${base}/expenses/${expense.id}/restore`],
    ];

    for (const [method, path, body] of attempts) {
      const res = await request(path, { method, token: mallory.token, ...(body === undefined ? {} : { body }) });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body.error.code).toBe('TRIP_ACCESS_DENIED');
    }

    const post = await addExpense(mallory, trip.id, expenseBody(mallory.me.id, [mallory.me.id], 100));
    expect(post.status).toBe(403);

    const settlement = await request(`${base}/settlements`, {
      method: 'POST',
      token: mallory.token,
      headers: { 'Idempotency-Key': idempotencyKey() },
      body: { senderId: alice.me.id, receiverId: mallory.me.id, amountMinor: 100, settlementDate: '2027-06-03' },
    });
    expect(settlement.status).toBe(403);

    const unchanged = await request(base, { token: alice.token });
    expect(unchanged.body.trip.title).toBe(trip.title);
  });

  it('ответ одинаков для чужой и несуществующей поездки', async () => {
    const mallory = await login('Мэллори');
    const alice = await login('Алиса');
    const trip = await createTrip(alice);
    const foreign = await request(`/api/trips/${trip.id}`, { token: mallory.token });
    const missing = await request('/api/trips/00000000-0000-0000-0000-000000000000', { token: mallory.token });
    expect(foreign.status).toBe(missing.status);
    expect(foreign.body).toEqual(missing.body);
  });

  it('расход другой поездки нельзя изменить через свою поездку', async () => {
    const alice = await login('Алиса');
    const mallory = await login('Мэллори');
    const victimTrip = await createTrip(alice);
    const { body: expense } = await addExpense(alice, victimTrip.id, expenseBody(alice.me.id, [alice.me.id], 500));
    const ownTrip = await createTrip(mallory);

    const res = await request(`/api/trips/${ownTrip.id}/expenses/${expense.id}`, {
      method: 'PATCH',
      token: mallory.token,
      body: { ...expenseBody(mallory.me.id, [mallory.me.id], 1), version: 1 },
    });
    expect(res.status).toBe(404);
    const del = await request(`/api/trips/${ownTrip.id}/expenses/${expense.id}`, { method: 'DELETE', token: mallory.token, body: { version: 1 } });
    expect(del.status).toBe(404);
  });

  it('экспорт требует подписанной ссылки и действующего участия', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const trip = await createTrip(alice);
    await joinTrip(alice, trip.id, bob);

    expect((await request(`/api/trips/${trip.id}/export?format=csv`)).status).toBe(401);
    expect((await request(`/api/trips/${trip.id}/export?format=csv&token=forged.1.abcd`)).status).toBe(401);

    const link = await request(`/api/trips/${trip.id}/export-link?format=csv`, { method: 'POST', token: bob.token });
    const path = new URL(link.body.url).pathname + new URL(link.body.url).search;
    expect((await request(path)).status).toBe(200);

    // Формат и поездка входят в подпись.
    expect((await request(path.replace('format=csv', 'format=json'))).status).toBe(401);

    await request(`/api/trips/${trip.id}/leave`, { method: 'POST', token: bob.token });
    expect((await request(path)).status).toBe(403);
  });
});
