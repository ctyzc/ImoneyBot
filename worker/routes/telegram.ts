import { Hono } from 'hono';
import type { AppContext } from '../env';
import { errors } from '../errors';
import { hmacKey, hmacSign, hmacVerify } from '../lib/crypto';
import { markBotReachable, upsertTelegramUser } from '../services/users';
import { callBotApi, sendMessage } from '../telegram/api';
import { botText } from '../telegram/messages';

interface TelegramUpdate {
  update_id: number;
  message?: {
    text?: string;
    chat: { id: number; type: string };
    from?: { id: number; is_bot?: boolean; first_name: string; last_name?: string; username?: string };
  };
  my_chat_member?: {
    chat: { type: string };
    from: { id: number };
    new_chat_member: { status: string };
  };
}

export const telegramRoutes = new Hono<AppContext>();

/** Сравнение через HMAC занимает постоянное время независимо от содержимого и длины строк. */
async function secretsMatch(actual: string, expected: string): Promise<boolean> {
  const key = await hmacKey(expected);
  return hmacVerify(key, await hmacSign(key, expected), actual);
}

telegramRoutes.post('/webhook', async (c) => {
  const provided = c.req.header('X-Telegram-Bot-Api-Secret-Token');
  if (!provided || !c.env.WEBHOOK_SECRET || !(await secretsMatch(provided, c.env.WEBHOOK_SECRET))) {
    throw errors.unauthorized();
  }

  const update = (await c.req.json().catch(() => null)) as TelegramUpdate | null;
  if (!update || !Number.isSafeInteger(update.update_id)) return c.json({ ok: true });

  const db = c.env.DB;
  const claim = await db
    .prepare('INSERT OR IGNORE INTO processed_telegram_updates (update_id, processed_at) VALUES (?, ?)')
    .bind(update.update_id, Date.now())
    .run();
  if (claim.meta.changes === 0) return c.json({ ok: true });

  // На любой внутренний сбой отвечаем 200: иначе Telegram будет бесконечно повторять доставку.
  try {
    await handleUpdate(c.env, new URL(c.req.url).origin, update);
  } catch (error) {
    console.error('Webhook handling failed', { name: error instanceof Error ? error.name : 'unknown' });
  }
  return c.json({ ok: true });
});

/** Первая часть имени хоста — имя Worker: смена поддомена аккаунта её не меняет. */
function workerName(url: string): string | null {
  try {
    return new URL(url).hostname.split('.')[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * Привязывает бота к текущему адресу приложения, например после смены поддомена workers.dev.
 * Токен бота уже лежит в секретах Worker, поэтому снаружи достаточно WEBHOOK_SECRET.
 */
telegramRoutes.post('/setup', async (c) => {
  const provided = c.req.header('X-Setup-Secret');
  if (!provided || !c.env.WEBHOOK_SECRET || !(await secretsMatch(provided, c.env.WEBHOOK_SECRET))) {
    throw errors.unauthorized();
  }

  const origin = new URL(c.req.url).origin;
  const webhookUrl = `${origin}/api/telegram/webhook`;
  try {
    const current = await callBotApi<{ url?: string }>(c.env.BOT_TOKEN, 'getWebhookInfo');
    const previous = current.url || null;
    // Чужой адрес означает, что бот подключён к другому проекту: молча его не перехватываем.
    if (previous && previous !== webhookUrl && workerName(previous) !== workerName(origin) && c.req.query('force') !== '1') {
      return c.json({ error: { code: 'WEBHOOK_TAKEN', message: 'Бот подключён к другому проекту.' }, previous }, 409);
    }
    await callBotApi(c.env.BOT_TOKEN, 'setWebhook', {
      url: webhookUrl,
      secret_token: c.env.WEBHOOK_SECRET,
      allowed_updates: ['message', 'my_chat_member'],
    });
    await callBotApi(c.env.BOT_TOKEN, 'setChatMenuButton', {
      menu_button: { type: 'web_app', text: "I'Money", web_app: { url: `${origin}/` } },
    });
    return c.json({ ok: true, webhook: webhookUrl, previous });
  } catch (error) {
    return c.json({ error: { code: 'TELEGRAM_ERROR', message: error instanceof Error ? error.message : 'Telegram недоступен.' } }, 502);
  }
});

async function handleUpdate(env: AppContext['Bindings'], origin: string, update: TelegramUpdate): Promise<void> {
  if (update.my_chat_member?.chat.type === 'private') {
    await handleChatMemberChange(env, update.my_chat_member);
    return;
  }

  const message = update.message;
  if (!message?.from || message.from.is_bot || message.chat.type !== 'private') return;

  const command = /^\/([a-z]+)(?:@\w+)?(?:\s|$)/i.exec(message.text ?? '')?.[1]?.toLowerCase();
  const chatId = message.chat.id;
  const openApp = { text: botText.openApp, webAppUrl: `${origin}/` };

  switch (command) {
    case 'start': {
      const user = await upsertTelegramUser(env.DB, {
        telegramId: message.from.id,
        firstName: message.from.first_name,
        lastName: message.from.last_name,
        username: message.from.username,
      });
      await markBotReachable(env.DB, user.id);
      await sendMessage(env.BOT_TOKEN, chatId, botText.start(user.display_name), openApp);
      return;
    }
    case 'app':
      await sendMessage(env.BOT_TOKEN, chatId, botText.app, openApp);
      return;
    case 'settings':
      await sendMessage(env.BOT_TOKEN, chatId, botText.settings, {
        text: botText.openSettings,
        webAppUrl: `${origin}/settings`,
      });
      return;
    case 'help':
      await sendMessage(env.BOT_TOKEN, chatId, botText.help, openApp);
      return;
    default:
      await sendMessage(env.BOT_TOKEN, chatId, botText.unknown);
  }
}

/** Пользователь заблокировал бота или снова разрешил ему писать. */
async function handleChatMemberChange(
  env: AppContext['Bindings'],
  change: NonNullable<TelegramUpdate['my_chat_member']>,
): Promise<void> {
  const user = await env.DB.prepare('SELECT id FROM users WHERE telegram_id = ?')
    .bind(change.from.id)
    .first<{ id: string }>();
  if (!user) return;
  const now = Date.now();
  if (change.new_chat_member.status === 'kicked') {
    await env.DB.prepare(
      `INSERT INTO notification_settings (user_id, bot_blocked_at, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET bot_blocked_at = excluded.bot_blocked_at, updated_at = excluded.updated_at`,
    )
      .bind(user.id, now, now)
      .run();
  } else if (change.new_chat_member.status === 'member') {
    await markBotReachable(env.DB, user.id, now);
  }
}
