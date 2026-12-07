import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppContext } from '../env';
import { AppError, errors } from '../errors';
import { isGuardFailure, isUniqueViolation } from '../db/tx';
import { sha256Hex } from '../lib/crypto';

export interface IdempotentPlan {
  status: ContentfulStatusCode;
  body: unknown;
  /** Запросы операции. Выполняются одной транзакцией вместе с записью ключа. */
  statements: D1PreparedStatement[];
  afterCommit?: () => void;
}

/**
 * Гарантирует, что операция с одним Idempotency-Key выполнится ровно один раз.
 * Ключ пишется в той же транзакции, что и данные: при гонке двух одинаковых запросов
 * второй нарушит первичный ключ, его batch целиком откатится, и он получит сохранённый ответ.
 */
export async function runIdempotent(
  c: Context<AppContext>,
  scope: string,
  rawBody: string,
  plan: () => Promise<IdempotentPlan>,
): Promise<Response> {
  const key = c.req.header('Idempotency-Key');
  if (!key || !/^[A-Za-z0-9_-]{8,128}$/.test(key)) {
    throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Запрос нельзя выполнить безопасно. Повторите действие.');
  }

  const db = c.env.DB;
  const userId = c.get('userId');
  const requestHash = await sha256Hex(`${scope}\n${rawBody}`);

  const replay = async (): Promise<Response | null> => {
    const stored = await db
      .prepare(
        `SELECT request_hash, response_status, response_body FROM idempotency_keys
         WHERE user_id = ? AND idempotency_key = ?`,
      )
      .bind(userId, key)
      .first<{ request_hash: string; response_status: number; response_body: string }>();
    if (!stored) return null;
    if (stored.request_hash !== requestHash) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Запрос нельзя выполнить безопасно. Повторите действие.');
    }
    return new Response(stored.response_body, {
      status: stored.response_status,
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'Idempotency-Replayed': 'true' },
    });
  };

  const existing = await replay();
  if (existing) return existing;

  const { status, body, statements, afterCommit } = await plan();
  const serialized = JSON.stringify(body);

  try {
    await db.batch([
      ...statements,
      db
        .prepare(
          `INSERT INTO idempotency_keys (user_id, idempotency_key, request_hash, response_status, response_body, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(userId, key, requestHash, status, serialized, Date.now()),
    ]);
  } catch (error) {
    if (isUniqueViolation(error, 'idempotency_keys')) {
      const raced = await replay();
      if (raced) return raced;
    }
    // Условие в этих операциях одно: участник всё ещё состоит в поездке.
    if (isGuardFailure(error)) throw errors.tripAccess();
    throw error;
  }

  afterCommit?.();
  return new Response(serialized, {
    status,
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
  });
}
