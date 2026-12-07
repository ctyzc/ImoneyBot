import type { Me } from '../../shared/types';
import { toMe, type UserRow } from '../db/mappers';
import type { Env } from '../env';
import { errors } from '../errors';

export interface TelegramProfile {
  telegramId: number;
  firstName: string;
  lastName?: string | undefined;
  username?: string | undefined;
  photoUrl?: string | undefined;
  allowsWriteToPm?: boolean | undefined;
}

/** Создаёт профиль или обновляет данные из Telegram. Собственное имя в I'Money при этом сохраняется. */
export async function upsertTelegramUser(db: D1Database, profile: TelegramProfile, now = Date.now()): Promise<UserRow> {
  const telegramName = [profile.firstName, profile.lastName].filter(Boolean).join(' ').slice(0, 64) || 'Пользователь';
  const photoUrl = profile.photoUrl?.startsWith('https://') ? profile.photoUrl : null;
  const username = profile.username ?? null;

  const row = await db
    .prepare(
      `INSERT INTO users (id, telegram_id, username, username_lower, display_name, avatar_url, last_seen_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (telegram_id) DO UPDATE SET
         username = excluded.username,
         username_lower = excluded.username_lower,
         display_name = CASE WHEN users.display_name_custom = 1 THEN users.display_name ELSE excluded.display_name END,
         avatar_url = COALESCE(excluded.avatar_url, users.avatar_url),
         last_seen_at = excluded.last_seen_at,
         updated_at = excluded.updated_at
       RETURNING *`,
    )
    .bind(
      crypto.randomUUID(),
      profile.telegramId,
      username,
      username?.toLowerCase() ?? null,
      telegramName,
      photoUrl,
      now,
      now,
      now,
    )
    .first<UserRow>();
  if (!row) throw new Error('User upsert returned nothing');

  if (profile.allowsWriteToPm) await markBotReachable(db, row.id, now);
  return row;
}

/** Диалог с ботом открыт: /start или allows_write_to_pm из подписанных initData. */
export async function markBotReachable(db: D1Database, userId: string, now = Date.now()): Promise<void> {
  await db
    .prepare(
      `INSERT INTO notification_settings (user_id, bot_started_at, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET
         bot_started_at = COALESCE(notification_settings.bot_started_at, excluded.bot_started_at),
         bot_blocked_at = NULL,
         updated_at = excluded.updated_at`,
    )
    .bind(userId, now, now)
    .run();
}

export async function loadMe(env: Env, userId: string): Promise<Me> {
  const row = await env.DB.prepare(
    `SELECT u.*, (n.bot_started_at IS NOT NULL AND n.bot_blocked_at IS NULL) AS reachable
     FROM users u LEFT JOIN notification_settings n ON n.user_id = u.id
     WHERE u.id = ?`,
  )
    .bind(userId)
    .first<UserRow & { reachable: number | null }>();
  if (!row) throw errors.unauthorized();
  return toMe(row, row.reachable === 1, env.BOT_USERNAME);
}
