import { Hono } from 'hono';
import type { ApiErrorBody } from '../shared/types';
import type { AppContext, Env } from './env';
import { AppError } from './errors';
import { authRoutes } from './routes/auth';
import { expenseRoutes } from './routes/expenses';
import { exportRoutes } from './routes/export';
import { friendRoutes } from './routes/friends';
import { inviteRoutes } from './routes/invites';
import { meRoutes } from './routes/me';
import { settlementRoutes } from './routes/settlements';
import { telegramRoutes } from './routes/telegram';
import { tripRoutes } from './routes/trips';
import { runCleanup } from './services/cleanup';

export const app = new Hono<AppContext>();

app.onError((error, c) => {
  if (error instanceof AppError) {
    const body: ApiErrorBody = {
      error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) },
    };
    return c.json(body, error.status);
  }
  // В лог — только тип и текст ошибки базы; тело запроса и initData не логируются никогда.
  console.error('Unhandled error', { path: new URL(c.req.url).pathname.replace(/[0-9a-f-]{36}/g, ':id'), name: error.name, message: error.message });
  const body: ApiErrorBody = { error: { code: 'INTERNAL_ERROR', message: 'Сервер временно недоступен. Попробуйте позже.' } };
  return c.json(body, 500);
});

const api = new Hono<AppContext>();

api.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
});

api.get('/health', (c) => c.json({ ok: true }));
api.route('/auth', authRoutes);
api.route('/telegram', telegramRoutes);
// Экспорт регистрируется раньше: его GET авторизуется подписью ссылки, а не Bearer-токеном.
api.route('/trips', exportRoutes);
api.route('/trips', tripRoutes);
api.route('/trips', expenseRoutes);
api.route('/trips', settlementRoutes);
api.route('/', inviteRoutes);
api.route('/', friendRoutes);
api.route('/', meRoutes);

// notFound вложенного приложения Hono не вызывает, а неизвестный путь не должен уйти в Static Assets.
api.all('*', (c) => {
  const body: ApiErrorBody = { error: { code: 'NOT_FOUND', message: 'Запись не найдена.' } };
  return c.json(body, 404);
});

app.route('/api', api);

// Всё, что не /api, обслуживают Static Assets (см. run_worker_first в wrangler.jsonc).
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default {
  fetch: app.fetch,
  scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runCleanup(env.DB));
  },
} satisfies ExportedHandler<Env>;
