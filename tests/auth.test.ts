import { describe, expect, it } from 'vitest';
import { verifyInitData } from '../worker/telegram/initData';
import { createSessionToken, verifySessionToken } from '../worker/services/session';
import { initDataFor, login, nowSeconds, request, signInitData, testEnv } from './helpers';

const user = JSON.stringify({ id: 777, first_name: 'Мария', username: 'maria' });

describe('проверка initData', () => {
  it('принимает корректную подпись', async () => {
    const initData = await signInitData({ auth_date: String(nowSeconds()), user, start_param: 'friend_abc' });
    const result = await verifyInitData(initData, testEnv.BOT_TOKEN);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.user.id).toBe(777);
      expect(result.data.startParam).toBe('friend_abc');
    }
  });

  it('учитывает поле signature как обычное поле data-check-string', async () => {
    const initData = await signInitData({ auth_date: String(nowSeconds()), user, signature: 'abc123' });
    expect((await verifyInitData(initData, testEnv.BOT_TOKEN)).ok).toBe(true);
  });

  it('отклоняет подпись другого бота', async () => {
    const initData = await signInitData({ auth_date: String(nowSeconds()), user }, '999:OTHER_BOT');
    expect(await verifyInitData(initData, testEnv.BOT_TOKEN)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('отклоняет подмену Telegram ID после подписи', async () => {
    const initData = await signInitData({ auth_date: String(nowSeconds()), user });
    const tampered = new URLSearchParams(initData);
    tampered.set('user', JSON.stringify({ id: 1, first_name: 'Злоумышленник' }));
    expect(await verifyInitData(tampered.toString(), testEnv.BOT_TOKEN)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('отклоняет просроченные данные', async () => {
    const initData = await signInitData({ auth_date: String(nowSeconds() - 25 * 3600), user });
    expect(await verifyInitData(initData, testEnv.BOT_TOKEN)).toEqual({ ok: false, reason: 'expired' });
  });

  it('отклоняет дату из будущего', async () => {
    const initData = await signInitData({ auth_date: String(nowSeconds() + 3600), user });
    expect(await verifyInitData(initData, testEnv.BOT_TOKEN)).toEqual({ ok: false, reason: 'expired' });
  });

  it.each(['', 'user=1', 'hash=zz', 'hash=abcd&auth_date=1'])('отклоняет мусор: «%s»', async (input) => {
    expect((await verifyInitData(input, testEnv.BOT_TOKEN)).ok).toBe(false);
  });
});

describe('POST /api/auth/telegram', () => {
  it('создаёт профиль при первом входе и находит его при повторном', async () => {
    const initData = await initDataFor({ id: 5001, first_name: 'Алексей', username: 'Alexey' });
    const first = await request('/api/auth/telegram', { method: 'POST', body: { initData } });
    expect(first.status).toBe(200);
    expect(first.body.me).toMatchObject({ telegramId: 5001, displayName: 'Алексей', username: 'Alexey', theme: 'system' });

    const second = await request('/api/auth/telegram', { method: 'POST', body: { initData } });
    expect(second.body.me.id).toBe(first.body.me.id);
  });

  it('не создаёт профиль и не выдаёт токен при плохой подписи', async () => {
    const initData = await signInitData({ auth_date: String(nowSeconds()), user: JSON.stringify({ id: 5002, first_name: 'X' }) }, 'wrong');
    const response = await request('/api/auth/telegram', { method: 'POST', body: { initData } });
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('INIT_DATA_INVALID');
    const row = await testEnv.DB.prepare('SELECT id FROM users WHERE telegram_id = 5002').first();
    expect(row).toBeNull();
  });

  it('сообщает об устаревшем входе отдельным кодом', async () => {
    const initData = await signInitData({ auth_date: String(nowSeconds() - 90_000), user: JSON.stringify({ id: 5003, first_name: 'X' }) });
    const response = await request('/api/auth/telegram', { method: 'POST', body: { initData } });
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('AUTH_EXPIRED');
  });

  it('собственное имя в приложении переживает повторный вход, смена username — тоже', async () => {
    const initData = await initDataFor({ id: 5004, first_name: 'Telegram', username: 'old_name' });
    const { body: auth } = await request('/api/auth/telegram', { method: 'POST', body: { initData } });
    await request('/api/me', { method: 'PATCH', token: auth.token, body: { displayName: 'Моё имя' } });

    const renamed = await initDataFor({ id: 5004, first_name: 'Другое', username: 'new_name' });
    const { body } = await request('/api/auth/telegram', { method: 'POST', body: { initData: renamed } });
    expect(body.me.id).toBe(auth.me.id);
    expect(body.me.displayName).toBe('Моё имя');
    expect(body.me.username).toBe('new_name');
  });

  it('пользователь без username входит нормально', async () => {
    const initData = await initDataFor({ id: 5005, first_name: 'Без ника' });
    const { status, body } = await request('/api/auth/telegram', { method: 'POST', body: { initData } });
    expect(status).toBe(200);
    expect(body.me.username).toBeNull();
  });

  it('allows_write_to_pm из подписанных данных активирует уведомления', async () => {
    const on = await login('С разрешением', undefined, true);
    const off = await login('Без разрешения');
    expect(on.me.notificationsActive).toBe(true);
    expect(off.me.notificationsActive).toBe(false);
  });
});

describe('защита от частых запросов', () => {
  it('ограничивает попытки входа с одного адреса', async () => {
    const headers = { 'CF-Connecting-IP': '203.0.113.7' };
    const statuses: number[] = [];
    for (let i = 0; i < 35; i += 1) {
      statuses.push((await request('/api/auth/telegram', { method: 'POST', body: { initData: 'hash=00' }, headers })).status);
    }
    expect(statuses.slice(0, 30).every((status) => status === 401)).toBe(true);
    expect(statuses.slice(30).every((status) => status === 429)).toBe(true);
  });

  it('ограничивает поиск пользователей', async () => {
    const alice = await login('Алиса');
    const statuses: number[] = [];
    for (let i = 0; i < 32; i += 1) {
      statuses.push((await request('/api/users/search?q=someone', { token: alice.token })).status);
    }
    expect(statuses.filter((status) => status === 200).length).toBeLessThanOrEqual(30);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe('сессионный токен', () => {
  it('отклоняет подделку, чужую подпись и истёкший срок', async () => {
    const { token } = await createSessionToken('secret-one', 'user-1');
    expect(await verifySessionToken('secret-one', token)).toEqual({ ok: true, userId: 'user-1' });
    expect((await verifySessionToken('secret-two', token)).ok).toBe(false);

    const forged = token.replace('user-1', 'user-2');
    expect((await verifySessionToken('secret-one', forged)).ok).toBe(false);

    const old = await createSessionToken('secret-one', 'user-1', Date.now() - 48 * 3600 * 1000);
    expect(await verifySessionToken('secret-one', old.token)).toEqual({ ok: false, expired: true });
  });

  it('API без токена и с поддельным токеном не отдаёт данные', async () => {
    expect((await request('/api/me')).status).toBe(401);
    expect((await request('/api/trips')).status).toBe(401);
    expect((await request('/api/me', { token: 's.x.9999999999999.deadbeef' })).status).toBe(401);
  });

  it('заголовок с чужим Telegram ID не влияет на личность', async () => {
    const alice = await login('Алиса');
    const { body } = await request('/api/me', {
      token: alice.token,
      headers: { 'X-Telegram-Id': '1', 'X-User-Id': 'someone-else' },
    });
    expect(body.id).toBe(alice.me.id);
  });
});

describe('dev-вход', () => {
  const body = { telegramId: 9001, firstName: 'Тест' };
  const devEnv = { APP_ENV: 'development', DEV_AUTH: '1' };

  it('работает только при всех условиях одновременно', async () => {
    const ok = await request('/api/auth/dev', { method: 'POST', body, env: devEnv, origin: 'http://localhost:5173' });
    expect(ok.status).toBe(200);
  });

  it('недоступен при APP_ENV=production', async () => {
    const res = await request('/api/auth/dev', {
      method: 'POST',
      body,
      env: { APP_ENV: 'production', DEV_AUTH: '1' },
      origin: 'http://localhost:5173',
    });
    expect(res.status).toBe(404);
  });

  it('недоступен без DEV_AUTH', async () => {
    const res = await request('/api/auth/dev', {
      method: 'POST',
      body,
      env: { APP_ENV: 'development', DEV_AUTH: '0' },
      origin: 'http://localhost:5173',
    });
    expect(res.status).toBe(404);
  });

  it('недоступен с публичного адреса, даже если переменные выставлены', async () => {
    const res = await request('/api/auth/dev', {
      method: 'POST',
      body,
      env: devEnv,
      origin: 'https://imoney.example.workers.dev',
    });
    expect(res.status).toBe(404);
  });
});
