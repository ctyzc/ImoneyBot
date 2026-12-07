/**
 * D1 batch() выполняется как одна транзакция, но не умеет условных переходов.
 * guard() добавляет условие: если SQL-выражение ложно, CHECK таблицы tx_guard
 * прерывает batch и откатывает все его запросы, в том числе уже выполненные.
 */
export function guard(db: D1Database, conditionSql: string, ...binds: unknown[]): D1PreparedStatement[] {
  return [
    db.prepare(`INSERT INTO tx_guard (ok) SELECT (${conditionSql})`).bind(...binds),
    db.prepare('DELETE FROM tx_guard'),
  ];
}

export function isGuardFailure(error: unknown): boolean {
  return error instanceof Error && error.message.includes('tx_guard_failed');
}

export function isUniqueViolation(error: unknown, target?: string): boolean {
  if (!(error instanceof Error) || !error.message.includes('UNIQUE constraint failed')) return false;
  return target === undefined || error.message.includes(target);
}

/** Условие: пользователь — действующий участник неудалённой поездки. */
export function activeMemberCondition(): string {
  return `EXISTS (SELECT 1 FROM trip_members m JOIN trips t ON t.id = m.trip_id
    WHERE m.trip_id = ? AND m.user_id = ? AND m.left_at IS NULL AND t.deleted_at IS NULL)`;
}

export function bumpRevision(db: D1Database, tripId: string, now: number): D1PreparedStatement {
  return db.prepare('UPDATE trips SET revision = revision + 1, updated_at = ? WHERE id = ?').bind(now, tripId);
}

export function bumpUserSync(db: D1Database, userId: string): D1PreparedStatement {
  return db.prepare('UPDATE users SET sync_revision = sync_revision + 1 WHERE id = ?').bind(userId);
}

export function logActivity(
  db: D1Database,
  entry: {
    tripId: string;
    actorId: string;
    action: string;
    entityType: string;
    entityId: string;
    details?: unknown;
    now: number;
  },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO activity_log (id, trip_id, actor_id, action, entity_type, entity_id, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      entry.tripId,
      entry.actorId,
      entry.action,
      entry.entityType,
      entry.entityId,
      entry.details === undefined ? null : JSON.stringify(entry.details),
      entry.now,
    );
}
