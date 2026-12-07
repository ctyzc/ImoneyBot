import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCleanup } from '../worker/services/cleanup';
import { addExpense, createTrip, expenseBody, idempotencyKey, joinTrip, login, mockTelegram, request, testEnv } from './helpers';

const SECRET = { 'X-Telegram-Bot-Api-Secret-Token': 'test-webhook-secret' };
let mock: ReturnType<typeof mockTelegram> | undefined;
let updateCounter = 1;

afterEach(() => {
  mock?.restore();
  mock = undefined;
});

function commandUpdate(text: string, fromId = 42_000) {
  updateCounter += 1;
  return {
    update_id: Date.now() + updateCounter,
    message: {
      text,
      chat: { id: fromId, type: 'private' },
      from: { id: fromId, first_name: 'Алексей', username: 'alex_bot_test' },
    },
  };
}

describe('webhook', () => {
  it('отклоняет запрос без секрета и с неверным секретом', async () => {
    mock = mockTelegram();
    const update = commandUpdate('/start');
    expect((await request('/api/telegram/webhook', { method: 'POST', body: update })).status).toBe(401);
    const wrong = await request('/api/telegram/webhook', {
      method: 'POST',
      body: update,
      headers: { 'X-Telegram-Bot-Api-Secret-Token': 'guess' },
    });
    expect(wrong.status).toBe(401);
    expect(mock.messages).toEqual([]);
  });

  it('/start приветствует, показывает кнопку и активирует уведомления', async () => {
    mock = mockTelegram();
    const res = await request('/api/telegram/webhook', { method: 'POST', body: commandUpdate('/start', 42_001), headers: SECRET });
    expect(res.status).toBe(200);
    expect(mock.messages).toHaveLength(1);
    expect(mock.messages[0]!.chatId).toBe(42_001);
    expect(mock.messages[0]!.text).toContain('Алексей');
    expect(mock.messages[0]!.replyMarkup!.inline_keyboard[0]![0]).toEqual({
      text: "Открыть I'Money",
      web_app: { url: 'https://imoney.test/' },
    });
    const row = await testEnv.DB.prepare(
      `SELECT n.bot_started_at FROM users u JOIN notification_settings n ON n.user_id = u.id WHERE u.telegram_id = 42001`,
    ).first<{ bot_started_at: number }>();
    expect(row!.bot_started_at).toBeGreaterThan(0);
  });

  it.each([
    ['/app', 'https://imoney.test/'],
    ['/settings', 'https://imoney.test/settings'],
    ['/help', 'https://imoney.test/'],
    ['/app@imoney_test_bot', 'https://imoney.test/'],
  ])('%s открывает нужный экран', async (command, url) => {
    mock = mockTelegram();
    await request('/api/telegram/webhook', { method: 'POST', body: commandUpdate(command), headers: SECRET });
    expect(mock.messages[0]!.replyMarkup!.inline_keyboard[0]![0]!.web_app!.url).toBe(url);
  });

  it('повторная доставка update не выполняет команду дважды', async () => {
    mock = mockTelegram();
    const update = commandUpdate('/help');
    await request('/api/telegram/webhook', { method: 'POST', body: update, headers: SECRET });
    const repeat = await request('/api/telegram/webhook', { method: 'POST', body: update, headers: SECRET });
    expect(repeat.status).toBe(200);
    expect(mock.messages).toHaveLength(1);
  });

  it('игнорирует групповые чаты и не падает на мусоре', async () => {
    mock = mockTelegram();
    const group = commandUpdate('/start');
    group.message.chat.type = 'group';
    await request('/api/telegram/webhook', { method: 'POST', body: group, headers: SECRET });
    const garbage = await request('/api/telegram/webhook', { method: 'POST', body: { hello: 'world' }, headers: SECRET });
    expect(garbage.status).toBe(200);
    expect(mock.messages).toEqual([]);
  });

  it('сбой Telegram не приводит к ошибке webhook', async () => {
    mock = mockTelegram(() => new Response('{"ok":false}', { status: 500 }));
    const res = await request('/api/telegram/webhook', { method: 'POST', body: commandUpdate('/help'), headers: SECRET });
    expect(res.status).toBe(200);
  });

  it('блокировка бота отключает отправку, разблокировка возвращает', async () => {
    mock = mockTelegram();
    const alice = await login('Алиса', undefined, true);
    const change = (status: string) => ({
      update_id: Date.now() + (updateCounter += 1),
      my_chat_member: { chat: { type: 'private' }, from: { id: alice.me.telegramId }, new_chat_member: { status } },
    });
    await request('/api/telegram/webhook', { method: 'POST', body: change('kicked'), headers: SECRET });
    expect((await request('/api/me', { token: alice.token })).body.notificationsActive).toBe(false);
    await request('/api/telegram/webhook', { method: 'POST', body: change('member'), headers: SECRET });
    expect((await request('/api/me', { token: alice.token })).body.notificationsActive).toBe(true);
  });
});

describe('уведомления', () => {
  async function pair(bobLevel?: string) {
    const alice = await login('Алиса', undefined, true);
    const bob = await login('Боб', undefined, true);
    const trip = await createTrip(alice, { title: 'Италия <2027>' });
    await joinTrip(alice, trip.id, bob);
    if (bobLevel) await request('/api/me/preferences', { method: 'PATCH', token: bob.token, body: { notificationLevel: bobLevel } });
    return { alice, bob, trip };
  }

  it('новый расход: текст, кнопка, автор не получает своё же сообщение', async () => {
    const { alice, bob, trip } = await pair();
    mock = mockTelegram();
    await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 3500, { title: 'Ресторан' }));

    expect(mock.messages).toHaveLength(1);
    const message = mock.messages[0]!;
    expect(message.chatId).toBe(bob.me.telegramId);
    expect(message.text).toContain('Италия &lt;2027&gt;');
    expect(message.text).toContain('Ресторан');
    expect(message.text).toContain('35 €');
    expect(message.text).toContain('поровну');
    expect(message.replyMarkup!.inline_keyboard[0]![0]!.web_app!.url).toBe(`https://imoney.test/trips/${trip.id}`);
  });

  it('уровень «только важные» пропускает расходы, но доставляет запрос перевода', async () => {
    const { alice, bob, trip } = await pair('important');
    mock = mockTelegram();
    await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 3500));
    expect(mock.messages).toEqual([]);

    await request(`/api/trips/${trip.id}/settlements`, {
      method: 'POST',
      token: alice.token,
      headers: { 'Idempotency-Key': idempotencyKey() },
      body: { senderId: alice.me.id, receiverId: bob.me.id, amountMinor: 100, settlementDate: '2027-06-03' },
    });
    expect(mock.messages).toHaveLength(1);
    expect(mock.messages[0]!.text).toContain('Подтвердите');
  });

  it('уровень «отключены» не отправляет ничего', async () => {
    const { alice, bob, trip } = await pair('off');
    mock = mockTelegram();
    await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 3500));
    await request(`/api/trips/${trip.id}`, { method: 'PATCH', token: alice.token, body: { version: 1, budgetMinor: 5000 } });
    expect(mock.messages).toEqual([]);
  });

  it('бот не пишет тем, у кого нет диалога; расход всё равно сохраняется', async () => {
    const alice = await login('Алиса', undefined, true);
    const bob = await login('Боб');
    const trip = await createTrip(alice);
    await joinTrip(alice, trip.id, bob);
    mock = mockTelegram();
    const res = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 100));
    expect(res.status).toBe(201);
    expect(mock.messages).toEqual([]);
  });

  it('ошибка Telegram не мешает сохранению, 403 отмечает блокировку', async () => {
    const { alice, bob, trip } = await pair();
    mock = mockTelegram(() => new Response('{"ok":false,"error_code":403}', { status: 403 }));
    const res = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 100));
    expect(res.status).toBe(201);
    expect((await request('/api/me', { token: bob.token })).body.notificationsActive).toBe(false);
  });

  it('повтор запроса не дублирует уведомление', async () => {
    const { alice, bob, trip } = await pair();
    mock = mockTelegram();
    const key = idempotencyKey();
    const body = expenseBody(alice.me.id, [alice.me.id, bob.me.id], 100);
    await addExpense(alice, trip.id, body, key);
    await addExpense(alice, trip.id, body, key);
    expect(mock.messages).toHaveLength(1);
  });

  it('поток расходов ограничивается', async () => {
    const { alice, bob, trip } = await pair();
    mock = mockTelegram();
    for (let i = 0; i < 8; i += 1) {
      await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id, bob.me.id], 100 + i));
    }
    expect(mock.messages).toHaveLength(5);
    const total = await request(`/api/trips/${trip.id}/expenses`, { token: bob.token });
    expect(total.body.total).toBe(8);
  });

  it('изменение бюджета и запрос в друзья отправляются', async () => {
    const { alice, bob, trip } = await pair();
    mock = mockTelegram();
    await request(`/api/trips/${trip.id}`, { method: 'PATCH', token: alice.token, body: { version: 1, budgetMinor: 50000 } });
    expect(mock.messages.at(-1)!.text).toContain('бюджет');

    await request('/api/friends/requests', { method: 'POST', token: alice.token, body: { userId: bob.me.id } });
    expect(mock.messages.at(-1)!.text).toContain('в друзья');
  });
});

describe('безопасность ответов и служебное', () => {
  it('токен бота не встречается в ответах API', async () => {
    const alice = await login('Алиса');
    const me = await request('/api/me', { token: alice.token });
    expect(JSON.stringify(me.body)).not.toContain(testEnv.BOT_TOKEN);
    expect(JSON.stringify(me.body)).not.toContain('TEST_TOKEN');
  });

  it('неизвестный путь API отвечает JSON, а не страницей приложения', async () => {
    const alice = await login('Алиса');
    const res = await request('/api/unknown/path', { token: alice.token });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('очистка удаляет старые служебные записи и не трогает финансы', async () => {
    const alice = await login('Алиса');
    const trip = await createTrip(alice);
    const { body: expense } = await addExpense(alice, trip.id, expenseBody(alice.me.id, [alice.me.id], 100));

    const deleted = await createTrip(alice, { title: 'Удалённая' });
    await request(`/api/trips/${deleted.id}`, { method: 'DELETE', token: alice.token, body: { confirmTitle: 'Удалённая' } });

    const future = Date.now() + 40 * 24 * 60 * 60 * 1000;
    await runCleanup(testEnv.DB, future);

    const db = testEnv.DB;
    expect(await db.prepare('SELECT id FROM expenses WHERE id = ?').bind(expense.id).first()).not.toBeNull();
    expect(await db.prepare('SELECT id FROM trips WHERE id = ?').bind(deleted.id).first()).toBeNull();
    expect(await db.prepare('SELECT 1 FROM idempotency_keys WHERE user_id = ?').bind(alice.me.id).first()).toBeNull();
    expect((await db.prepare('SELECT COUNT(*) AS n FROM tx_guard').first<{ n: number }>())!.n).toBe(0);
  });
});

describe('перенастройка бота на текущий адрес', () => {
  function mockBotApi(currentUrl: string) {
    const calls: { method: string; body: Record<string, unknown> }[] = [];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith('https://api.telegram.org/')) throw new Error(`Unexpected outbound request: ${url}`);
      const method = url.split('/').pop()!;
      calls.push({ method, body: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true, result: method === 'getWebhookInfo' ? { url: currentUrl } : true });
    });
    return { calls, restore: () => spy.mockRestore() };
  }
  const SETUP = { 'X-Setup-Secret': 'test-webhook-secret' };
  let api: ReturnType<typeof mockBotApi> | undefined;
  afterEach(() => api?.restore());

  it('требует секрет', async () => {
    api = mockBotApi('');
    expect((await request('/api/telegram/setup', { method: 'POST' })).status).toBe(401);
    expect((await request('/api/telegram/setup', { method: 'POST', headers: { 'X-Setup-Secret': 'wrong' } })).status).toBe(401);
    expect(api.calls).toHaveLength(0);
  });

  it('переносит webhook того же Worker со старого поддомена', async () => {
    api = mockBotApi('https://imoney-claude.old-sub.workers.dev/api/telegram/webhook');
    const res = await request('/api/telegram/setup', { method: 'POST', headers: SETUP, origin: 'https://imoney-claude.new-sub.workers.dev' });
    expect(res.status).toBe(200);
    const setWebhook = api.calls.find((call) => call.method === 'setWebhook');
    expect(setWebhook?.body).toMatchObject({
      url: 'https://imoney-claude.new-sub.workers.dev/api/telegram/webhook',
      secret_token: 'test-webhook-secret',
    });
    expect(api.calls.some((call) => call.method === 'setChatMenuButton')).toBe(true);
  });

  it('не перехватывает бота другого проекта без force', async () => {
    api = mockBotApi('https://imoney.some-sub.workers.dev/api/telegram/webhook');
    const options = { method: 'POST', headers: SETUP, origin: 'https://imoney-claude.new-sub.workers.dev' };
    const res = await request<{ error: { code: string } }>('/api/telegram/setup', options);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('WEBHOOK_TAKEN');
    expect(api.calls.map((call) => call.method)).toEqual(['getWebhookInfo']);

    expect((await request('/api/telegram/setup?force=1', options)).status).toBe(200);
  });
});
