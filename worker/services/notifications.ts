import type { Context } from 'hono';
import type { AppContext, Env } from '../env';
import { sendMessage } from '../telegram/api';

export type NotificationType =
  | 'trip_invite'
  | 'friend_request'
  | 'friend_accepted'
  | 'expense_added'
  | 'budget_changed'
  | 'settlement_request'
  | 'settlement_confirmed';

const IMPORTANT: ReadonlySet<NotificationType> = new Set([
  'trip_invite',
  'friend_request',
  'budget_changed',
  'settlement_request',
  'settlement_confirmed',
]);

// Защита от потока сообщений: когда в поездке вносят расходы пачкой, остальные увидят их в приложении.
const EXPENSE_THROTTLE_LIMIT = 5;
const EXPENSE_THROTTLE_WINDOW_MS = 10 * 60 * 1000;

export interface NotificationEvent {
  type: NotificationType;
  /** Один и тот же ключ не будет отправлен одному получателю дважды. */
  dedupeKey: string;
  recipients: string[];
  tripId?: string;
  text: string;
  buttonText: string;
  /** Путь внутри Mini App, например /trips/ID. */
  path: string;
}

interface RecipientRow {
  id: string;
  telegram_id: number;
  notification_preferences: string;
  bot_started_at: number | null;
  bot_blocked_at: number | null;
}

/** Отправка идёт после ответа клиенту. Сбой Telegram никогда не влияет на основную операцию. */
export function queueNotification(c: Context<AppContext>, event: NotificationEvent): void {
  const origin = new URL(c.req.url).origin;
  c.executionCtx.waitUntil(
    deliverNotification(c.env, origin, event).catch((error: unknown) => {
      console.error('Notification delivery failed', { type: event.type, name: error instanceof Error ? error.name : 'unknown' });
    }),
  );
}

export async function deliverNotification(env: Env, origin: string, event: NotificationEvent, now = Date.now()): Promise<void> {
  if (event.recipients.length === 0) return;
  const db = env.DB;
  const placeholders = event.recipients.map(() => '?').join(',');
  const { results } = await db
    .prepare(
      `SELECT u.id, u.telegram_id, u.notification_preferences, n.bot_started_at, n.bot_blocked_at
       FROM users u LEFT JOIN notification_settings n ON n.user_id = u.id
       WHERE u.id IN (${placeholders})`,
    )
    .bind(...event.recipients)
    .all<RecipientRow>();

  const webAppUrl = `${origin}${event.path}`;

  for (const recipient of results) {
    const level = recipient.notification_preferences;
    if (level === 'off' || (level === 'important' && !IMPORTANT.has(event.type))) continue;
    // Бот может писать только тем, у кого есть диалог с ним и кто его не заблокировал.
    if (recipient.bot_started_at === null || recipient.bot_blocked_at !== null) continue;

    if (event.type === 'expense_added' && event.tripId) {
      const recent = await db
        .prepare(
          `SELECT COUNT(*) AS count FROM notification_log
           WHERE user_id = ? AND trip_id = ? AND type = 'expense_added' AND created_at > ?`,
        )
        .bind(recipient.id, event.tripId, now - EXPENSE_THROTTLE_WINDOW_MS)
        .first<{ count: number }>();
      if ((recent?.count ?? 0) >= EXPENSE_THROTTLE_LIMIT) continue;
    }

    const claim = await db
      .prepare(
        `INSERT OR IGNORE INTO notification_log (dedupe_key, user_id, trip_id, type, status, created_at)
         VALUES (?, ?, ?, ?, 'pending', ?)`,
      )
      .bind(event.dedupeKey, recipient.id, event.tripId ?? null, event.type, now)
      .run();
    if (claim.meta.changes === 0) continue;

    const result = await sendMessage(env.BOT_TOKEN, recipient.telegram_id, event.text, {
      text: event.buttonText,
      webAppUrl,
    });

    await db
      .prepare('UPDATE notification_log SET status = ? WHERE dedupe_key = ? AND user_id = ?')
      .bind(result.ok ? 'sent' : 'failed', event.dedupeKey, recipient.id)
      .run();

    if (!result.ok && result.reason === 'blocked') {
      await db
        .prepare('UPDATE notification_settings SET bot_blocked_at = ?, updated_at = ? WHERE user_id = ?')
        .bind(now, now, recipient.id)
        .run();
    }
  }
}
