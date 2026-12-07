import { createMiddleware } from 'hono/factory';
import type { AppContext } from '../env';
import { errors } from '../errors';
import { checkMemoryLimit } from '../services/rateLimit';
import { verifySessionToken } from '../services/session';

/** Личность берётся только из подписанного токена; ID из запроса никогда не определяет пользователя. */
export const requireAuth = createMiddleware<AppContext>(async (c, next) => {
  // Группы маршрутов смонтированы на общих префиксах: проверяем токен один раз за запрос.
  if (c.get('userId')) return next();

  const header = c.req.header('Authorization');
  if (!header?.startsWith('Bearer ')) throw errors.unauthorized();

  const result = await verifySessionToken(c.env.SESSION_SECRET, header.slice('Bearer '.length));
  if (!result.ok) throw result.expired ? errors.authExpired() : errors.unauthorized();

  checkMemoryLimit(`user:${result.userId}`, 240, 60_000);
  c.set('userId', result.userId);
  await next();
});
