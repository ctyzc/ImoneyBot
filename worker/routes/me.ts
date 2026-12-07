import { Hono } from 'hono';
import { updatePreferencesSchema, updateProfileSchema } from '../../shared/schemas';
import type { SyncState } from '../../shared/types';
import type { AppContext } from '../env';
import { readJson } from '../lib/validate';
import { requireAuth } from '../middleware/auth';
import { loadMe } from '../services/users';

export const meRoutes = new Hono<AppContext>();
meRoutes.use('*', requireAuth);

meRoutes.get('/me', async (c) => c.json(await loadMe(c.env, c.get('userId'))));

meRoutes.patch('/me', async (c) => {
  const { data } = await readJson(c, updateProfileSchema);
  const userId = c.get('userId');
  await c.env.DB.prepare('UPDATE users SET display_name = ?, display_name_custom = 1, updated_at = ? WHERE id = ?')
    .bind(data.displayName, Date.now(), userId)
    .run();
  return c.json(await loadMe(c.env, userId));
});

meRoutes.patch('/me/preferences', async (c) => {
  const { data } = await readJson(c, updatePreferencesSchema);
  const userId = c.get('userId');
  await c.env.DB.prepare(
    `UPDATE users SET
       theme = COALESCE(?, theme),
       accent_color = COALESCE(?, accent_color),
       notification_preferences = COALESCE(?, notification_preferences),
       updated_at = ?
     WHERE id = ?`,
  )
    .bind(data.theme ?? null, data.accentColor ?? null, data.notificationLevel ?? null, Date.now(), userId)
    .run();
  return c.json(await loadMe(c.env, userId));
});

/** Лёгкая проверка для главных экранов: один запрос к базе вместо перезагрузки списков. */
meRoutes.get('/sync', async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT u.sync_revision AS personal,
       (SELECT COUNT(*) FROM trip_members m JOIN trips t ON t.id = m.trip_id
        WHERE m.user_id = u.id AND m.left_at IS NULL AND t.deleted_at IS NULL) AS trip_count,
       (SELECT COALESCE(SUM(t.revision), 0) FROM trip_members m JOIN trips t ON t.id = m.trip_id
        WHERE m.user_id = u.id AND m.left_at IS NULL AND t.deleted_at IS NULL) AS revision_sum
     FROM users u WHERE u.id = ?`,
  )
    .bind(c.get('userId'))
    .first<{ personal: number; trip_count: number; revision_sum: number }>();
  const body: SyncState = {
    trips: `${row?.trip_count ?? 0}:${row?.revision_sum ?? 0}`,
    personal: row?.personal ?? 0,
  };
  return c.json(body);
});
