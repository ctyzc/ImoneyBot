import { Hono } from 'hono';
import { devLoginSchema, telegramAuthSchema } from '../../shared/schemas';
import type { AuthResponse } from '../../shared/types';
import type { AppContext, Env } from '../env';
import { AppError, errors } from '../errors';
import { readJson } from '../lib/validate';
import { checkMemoryLimit } from '../services/rateLimit';
import { createSessionToken } from '../services/session';
import { loadMe, upsertTelegramUser } from '../services/users';
import { verifyInitData } from '../telegram/initData';

export const authRoutes = new Hono<AppContext>();

authRoutes.post('/telegram', async (c) => {
  checkMemoryLimit(`auth:${c.req.header('CF-Connecting-IP') ?? 'unknown'}`, 30, 60_000);
  const { data } = await readJson(c, telegramAuthSchema);

  const verified = await verifyInitData(data.initData, c.env.BOT_TOKEN);
  if (!verified.ok) {
    if (verified.reason === 'expired') throw errors.authExpired();
    throw new AppError(401, 'INIT_DATA_INVALID', 'Не удалось подтвердить вход через Telegram.');
  }

  const { user, startParam } = { user: verified.data.user, startParam: verified.data.startParam };
  const row = await upsertTelegramUser(c.env.DB, {
    telegramId: user.id,
    firstName: user.first_name,
    lastName: user.last_name,
    username: user.username,
    photoUrl: user.photo_url,
    allowsWriteToPm: user.allows_write_to_pm,
  });

  const session = await createSessionToken(c.env.SESSION_SECRET, row.id);
  const body: AuthResponse = {
    token: session.token,
    expiresAt: session.expiresAt,
    me: await loadMe(c.env, row.id),
    startParam,
  };
  return c.json(body);
});

/**
 * Вход под тестовым пользователем для локальной разработки. Защита в три слоя:
 * 1) код вырезается из production-сборки (__DEV_AUTH__ = false),
 * 2) нужны APP_ENV=development и DEV_AUTH=1 из локального .dev.vars,
 * 3) запрос обязан прийти на localhost.
 */
export function isDevAuthAllowed(env: Env, url: string): boolean {
  if (!__DEV_AUTH__) return false;
  const hostname = new URL(url).hostname;
  return (
    env.APP_ENV === 'development' &&
    env.DEV_AUTH === '1' &&
    (hostname === 'localhost' || hostname === '127.0.0.1')
  );
}

if (__DEV_AUTH__) {
  authRoutes.post('/dev', async (c) => {
    if (!isDevAuthAllowed(c.env, c.req.url)) throw errors.notFound();
    const { data } = await readJson(c, devLoginSchema);
    const row = await upsertTelegramUser(c.env.DB, {
      telegramId: data.telegramId,
      firstName: data.firstName,
      username: data.username,
      allowsWriteToPm: true,
    });
    const session = await createSessionToken(c.env.SESSION_SECRET, row.id);
    const body: AuthResponse = {
      token: session.token,
      expiresAt: session.expiresAt,
      me: await loadMe(c.env, row.id),
      startParam: null,
    };
    return c.json(body);
  });
}
