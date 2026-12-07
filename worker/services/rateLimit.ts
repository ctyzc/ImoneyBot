import { errors } from '../errors';

/**
 * Два уровня защиты. В памяти изолята — бесплатный лимит на все запросы (best effort:
 * у каждого изолята свой счётчик). В D1 — точный лимит на чувствительные операции,
 * где абьюз дорог: поиск пользователей, заявки, приглашения.
 */
const memoryBuckets = new Map<string, { windowStart: number; count: number }>();
const MEMORY_BUCKET_LIMIT = 5000;

export function checkMemoryLimit(key: string, limit: number, windowMs: number, now = Date.now()): void {
  const bucket = memoryBuckets.get(key);
  if (!bucket || now - bucket.windowStart >= windowMs) {
    if (memoryBuckets.size >= MEMORY_BUCKET_LIMIT) memoryBuckets.clear();
    memoryBuckets.set(key, { windowStart: now, count: 1 });
    return;
  }
  bucket.count += 1;
  if (bucket.count > limit) throw errors.rateLimited();
}

export async function checkPersistentLimit(
  db: D1Database,
  bucket: string,
  limit: number,
  windowSeconds: number,
  now = Date.now(),
): Promise<void> {
  const windowMs = windowSeconds * 1000;
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT (bucket, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(bucket, windowStart)
    .first<{ count: number }>();
  if ((row?.count ?? 0) > limit) throw errors.rateLimited();
}
