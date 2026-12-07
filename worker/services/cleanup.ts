const DAY_MS = 24 * 60 * 60 * 1000;

/** Ежедневная очистка служебных данных. Финансовые записи действующих поездок не затрагиваются. */
export async function runCleanup(db: D1Database, now = Date.now()): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM idempotency_keys WHERE created_at < ?').bind(now - 7 * DAY_MS),
    db.prepare('DELETE FROM processed_telegram_updates WHERE processed_at < ?').bind(now - 7 * DAY_MS),
    db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(now - DAY_MS),
    db.prepare('DELETE FROM notification_log WHERE created_at < ?').bind(now - 30 * DAY_MS),
    db.prepare('DELETE FROM friend_invites WHERE expires_at < ?').bind(now - 30 * DAY_MS),
    db.prepare(`DELETE FROM trip_invites WHERE status = 'pending' AND expires_at < ?`).bind(now - 30 * DAY_MS),
    // Поездка, удалённая создателем, недоступна сразу; строки стираются через 30 дней каскадно.
    db.prepare('DELETE FROM trips WHERE deleted_at IS NOT NULL AND deleted_at < ?').bind(now - 30 * DAY_MS),
  ]);
}
