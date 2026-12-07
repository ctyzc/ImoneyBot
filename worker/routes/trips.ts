import { Hono } from 'hono';
import {
  createTripInviteSchema,
  createTripSchema,
  deleteTripSchema,
  pageQuerySchema,
  updateTripSchema,
} from '../../shared/schemas';
import type {
  ActivityEntry,
  ActivityPage,
  InviteLink,
  TripCard,
  TripDetails,
  TripRevision,
  UserPublic,
} from '../../shared/types';
import { toTrip, toUserPublic, type TripRow, type UserRow } from '../db/mappers';
import { activeMemberCondition, bumpRevision, bumpUserSync, guard, isGuardFailure, logActivity } from '../db/tx';
import type { AppContext } from '../env';
import { AppError, errors } from '../errors';
import { randomToken, sha256Hex } from '../lib/crypto';
import { readJson, readQuery } from '../lib/validate';
import { requireAuth } from '../middleware/auth';
import { loadTripMembers, requireTripMember } from '../services/access';
import { balanceOf, loadFinance } from '../services/finance';
import { runIdempotent } from '../services/idempotency';
import { queueNotification } from '../services/notifications';
import { checkPersistentLimit } from '../services/rateLimit';
import { botText, notificationText } from '../telegram/messages';

const LINK_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DIRECT_INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type PublicRow = Pick<UserRow, 'id' | 'username' | 'display_name' | 'avatar_url'>;

export const tripRoutes = new Hono<AppContext>();
tripRoutes.use('*', requireAuth);

async function friendIdsAmong(db: D1Database, userId: string, candidates: string[]): Promise<Set<string>> {
  if (candidates.length === 0) return new Set();
  const placeholders = candidates.map(() => '?').join(',');
  const { results } = await db
    .prepare(
      `SELECT CASE WHEN user_id_1 = ?1 THEN user_id_2 ELSE user_id_1 END AS friend_id FROM friendships
       WHERE (user_id_1 = ?1 OR user_id_2 = ?1)
         AND CASE WHEN user_id_1 = ?1 THEN user_id_2 ELSE user_id_1 END IN (${placeholders})`,
    )
    .bind(userId, ...candidates)
    .all<{ friend_id: string }>();
  return new Set(results.map((row) => row.friend_id));
}

async function displayName(db: D1Database, userId: string): Promise<string> {
  const row = await db.prepare('SELECT display_name FROM users WHERE id = ?').bind(userId).first<{ display_name: string }>();
  return row?.display_name ?? '';
}

tripRoutes.get('/', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const [tripResult, memberResult, totalResult] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT t.* FROM trips t JOIN trip_members m ON m.trip_id = t.id
         WHERE m.user_id = ? AND m.left_at IS NULL AND t.deleted_at IS NULL
         ORDER BY t.start_date DESC, t.created_at DESC LIMIT 200`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT m.trip_id, u.id, u.username, u.display_name, u.avatar_url
         FROM trip_members m JOIN users u ON u.id = m.user_id
         WHERE m.left_at IS NULL AND m.trip_id IN (
           SELECT trip_id FROM trip_members WHERE user_id = ? AND left_at IS NULL
         ) ORDER BY m.joined_at, u.id`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT e.trip_id, SUM(e.amount_minor) AS total FROM expenses e
         WHERE e.deleted_at IS NULL AND e.trip_id IN (
           SELECT trip_id FROM trip_members WHERE user_id = ? AND left_at IS NULL
         ) GROUP BY e.trip_id`,
      )
      .bind(userId),
  ]);

  const membersByTrip = new Map<string, UserPublic[]>();
  for (const row of memberResult!.results as (PublicRow & { trip_id: string })[]) {
    const list = membersByTrip.get(row.trip_id) ?? [];
    list.push(toUserPublic(row));
    membersByTrip.set(row.trip_id, list);
  }
  const totals = new Map((totalResult!.results as { trip_id: string; total: number }[]).map((row) => [row.trip_id, row.total]));

  const trips: TripCard[] = (tripResult!.results as unknown as TripRow[]).map((row) => ({
    ...toTrip(row),
    members: membersByTrip.get(row.id) ?? [],
    totalSpentMinor: totals.get(row.id) ?? 0,
  }));
  return c.json({ trips });
});

tripRoutes.post('/', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const { data, raw } = await readJson(c, createTripSchema);

  return runIdempotent(c, 'trip.create', raw, async () => {
    const now = Date.now();
    const tripId = crypto.randomUUID();

    // Дружба не даёт доступа к поездке: выбранные при создании друзья получают приглашение.
    const candidates = [...new Set(data.memberIds)].filter((id) => id !== userId);
    const friends = await friendIdsAmong(db, userId, candidates);
    const invited = candidates.filter((id) => friends.has(id));

    const row: TripRow = {
      id: tripId,
      creator_id: userId,
      title: data.title,
      destination: data.destination,
      start_date: data.startDate,
      end_date: data.endDate,
      currency: data.currency,
      budget_amount_minor: data.budgetMinor,
      status: 'open',
      version: 1,
      revision: 1,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };

    const statements: D1PreparedStatement[] = [
      db
        .prepare(
          `INSERT INTO trips (id, creator_id, title, destination, start_date, end_date, currency, budget_amount_minor, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(tripId, userId, data.title, data.destination, data.startDate, data.endDate, data.currency, data.budgetMinor, now, now),
      db
        .prepare('INSERT INTO trip_members (id, trip_id, user_id, joined_at) VALUES (?, ?, ?, ?)')
        .bind(crypto.randomUUID(), tripId, userId, now),
      logActivity(db, {
        tripId,
        actorId: userId,
        action: 'trip.created',
        entityType: 'trip',
        entityId: tripId,
        details: { title: data.title },
        now,
      }),
    ];
    for (const friendId of invited) {
      statements.push(
        db
          .prepare(
            `INSERT INTO trip_invites (id, trip_id, created_by, invited_user_id, status, expires_at, created_at)
             VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
          )
          .bind(crypto.randomUUID(), tripId, userId, friendId, now + DIRECT_INVITE_TTL_MS, now),
        bumpUserSync(db, friendId),
      );
    }

    const actor = await displayName(db, userId);
    return {
      status: 201,
      body: { trip: toTrip(row) },
      statements,
      afterCommit: () => {
        if (invited.length === 0) return;
        queueNotification(c, {
          type: 'trip_invite',
          dedupeKey: `trip-created-invite:${tripId}`,
          recipients: invited,
          tripId,
          text: notificationText.tripInvite(actor, data.title),
          buttonText: botText.openApp,
          path: '/',
        });
      },
    };
  });
});

tripRoutes.get('/:id', async (c) => {
  const tripId = c.req.param('id');
  const trip = await requireTripMember(c.env.DB, tripId, c.get('userId'));
  const body: TripDetails = { trip, members: await loadTripMembers(c.env.DB, tripId) };
  return c.json(body);
});

tripRoutes.get('/:id/members', async (c) => {
  const tripId = c.req.param('id');
  await requireTripMember(c.env.DB, tripId, c.get('userId'));
  return c.json({ members: await loadTripMembers(c.env.DB, tripId) });
});

/** Самый лёгкий запрос для опроса изменений: одна строка по первичному ключу и уникальному индексу. */
tripRoutes.get('/:id/revision', async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT t.revision FROM trips t JOIN trip_members m ON m.trip_id = t.id
     WHERE t.id = ? AND t.deleted_at IS NULL AND m.user_id = ? AND m.left_at IS NULL`,
  )
    .bind(c.req.param('id'), c.get('userId'))
    .first<{ revision: number }>();
  if (!row) throw errors.tripAccess();
  const body: TripRevision = { revision: row.revision };
  return c.json(body);
});

tripRoutes.patch('/:id', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const tripId = c.req.param('id');
  const { data } = await readJson(c, updateTripSchema);

  const trip = await requireTripMember(db, tripId, userId);
  if (trip.version !== data.version) throw errors.conflict();

  const next = {
    title: data.title ?? trip.title,
    destination: data.destination ?? trip.destination,
    startDate: data.startDate ?? trip.startDate,
    endDate: data.endDate ?? trip.endDate,
    budgetMinor: data.budgetMinor === undefined ? trip.budgetMinor : data.budgetMinor,
    status: data.status ?? trip.status,
  };
  if (next.startDate > next.endDate) throw errors.validation([{ path: 'endDate', code: 'date_order' }]);

  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(next) as (keyof typeof next)[]) {
    if (next[key] !== trip[key]) changes[key] = { from: trip[key], to: next[key] };
  }
  if (Object.keys(changes).length === 0) return c.json({ trip });

  const now = Date.now();
  try {
    await db.batch([
      ...guard(db, activeMemberCondition(), tripId, userId),
      ...guard(db, 'EXISTS (SELECT 1 FROM trips WHERE id = ? AND version = ?)', tripId, data.version),
      db
        .prepare(
          `UPDATE trips SET title = ?, destination = ?, start_date = ?, end_date = ?, budget_amount_minor = ?,
             status = ?, version = version + 1, revision = revision + 1, updated_at = ?
           WHERE id = ?`,
        )
        .bind(next.title, next.destination, next.startDate, next.endDate, next.budgetMinor, next.status, now, tripId),
      logActivity(db, {
        tripId,
        actorId: userId,
        action: 'trip.updated',
        entityType: 'trip',
        entityId: tripId,
        details: { changes },
        now,
      }),
    ]);
  } catch (error) {
    if (isGuardFailure(error)) throw errors.conflict();
    throw error;
  }

  if (changes.budgetMinor) {
    const members = await loadTripMembers(db, tripId);
    queueNotification(c, {
      type: 'budget_changed',
      dedupeKey: `budget:${tripId}:${trip.version + 1}`,
      recipients: members.filter((m) => m.leftAt === null && m.id !== userId).map((m) => m.id),
      tripId,
      text: notificationText.budgetChanged({
        trip: next.title,
        actor: members.find((m) => m.id === userId)?.displayName ?? '',
        budgetMinor: next.budgetMinor,
        currency: trip.currency,
      }),
      buttonText: botText.viewTrip,
      path: `/trips/${tripId}`,
    });
  }

  return c.json({
    trip: { ...trip, ...next, version: trip.version + 1, revision: trip.revision + 1, updatedAt: now },
  });
});

/** Окончательное удаление доступно только создателю и требует ввода названия поездки. */
tripRoutes.delete('/:id', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const tripId = c.req.param('id');
  const { data } = await readJson(c, deleteTripSchema);

  const trip = await requireTripMember(db, tripId, userId);
  if (trip.creatorId !== userId) throw errors.forbidden('Удалить поездку может только её создатель.');
  if (data.confirmTitle.trim() !== trip.title) {
    throw new AppError(400, 'CONFIRMATION_MISMATCH', 'Название поездки введено неверно.');
  }

  const now = Date.now();
  await db.batch([
    db.prepare('UPDATE trips SET deleted_at = ?, revision = revision + 1, updated_at = ? WHERE id = ?').bind(now, now, tripId),
    logActivity(db, { tripId, actorId: userId, action: 'trip.deleted', entityType: 'trip', entityId: tripId, now }),
  ]);
  return c.json({ ok: true });
});

tripRoutes.post('/:id/leave', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const tripId = c.req.param('id');
  const trip = await requireTripMember(db, tripId, userId);

  const members = await loadTripMembers(db, tripId);
  const active = members.filter((member) => member.leftAt === null);
  if (active.length <= 1) {
    throw new AppError(409, 'LAST_MEMBER', 'Вы единственный участник. Поездку можно заархивировать или удалить.');
  }
  const finance = await loadFinance(db, trip);
  // Участник с ненулевым балансом не сможет подтвердить перевод после выхода.
  if (balanceOf(finance.balances, userId) !== 0) {
    throw new AppError(409, 'BALANCE_NOT_ZERO', 'Сначала закройте взаиморасчёты: ваш баланс должен быть равен нулю.');
  }

  const now = Date.now();
  const statements: D1PreparedStatement[] = [
    ...guard(db, activeMemberCondition(), tripId, userId),
    db.prepare('UPDATE trip_members SET left_at = ? WHERE trip_id = ? AND user_id = ?').bind(now, tripId, userId),
    db
      .prepare(
        `UPDATE settlements SET status = 'cancelled', updated_at = ?
         WHERE trip_id = ? AND status = 'pending' AND (sender_id = ? OR receiver_id = ?)`,
      )
      .bind(now, tripId, userId, userId),
  ];
  // Право окончательного удаления переходит к участнику с самым ранним присоединением.
  if (trip.creatorId === userId) {
    const successor = active.find((member) => member.id !== userId)!;
    statements.push(db.prepare('UPDATE trips SET creator_id = ? WHERE id = ?').bind(successor.id, tripId));
  }
  statements.push(
    bumpRevision(db, tripId, now),
    bumpUserSync(db, userId),
    logActivity(db, { tripId, actorId: userId, action: 'member.left', entityType: 'member', entityId: userId, now }),
  );
  await db.batch(statements);
  return c.json({ ok: true });
});

tripRoutes.post('/:id/invites', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const tripId = c.req.param('id');
  const { data } = await readJson(c, createTripInviteSchema);
  const trip = await requireTripMember(db, tripId, userId);
  await checkPersistentLimit(db, `trip-invite:${userId}`, 60, 3600);
  const now = Date.now();

  if (data.userId) {
    const friends = await friendIdsAmong(db, userId, [data.userId]);
    if (!friends.has(data.userId)) throw errors.forbidden('Пригласить в поездку можно только друга или по ссылке.');

    const member = await db
      .prepare('SELECT left_at FROM trip_members WHERE trip_id = ? AND user_id = ?')
      .bind(tripId, data.userId)
      .first<{ left_at: number | null }>();
    if (member && member.left_at === null) {
      throw new AppError(409, 'ALREADY_MEMBER', 'Этот пользователь уже участвует в поездке.');
    }

    const inviteId = crypto.randomUUID();
    const [insert] = await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO trip_invites (id, trip_id, created_by, invited_user_id, status, expires_at, created_at)
           VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
        )
        .bind(inviteId, tripId, userId, data.userId, now + DIRECT_INVITE_TTL_MS, now),
      bumpUserSync(db, data.userId),
      bumpRevision(db, tripId, now),
      logActivity(db, {
        tripId,
        actorId: userId,
        action: 'member.invited',
        entityType: 'member',
        entityId: data.userId,
        now,
      }),
    ]);
    if (insert!.meta.changes > 0) {
      queueNotification(c, {
        type: 'trip_invite',
        dedupeKey: `trip-invite:${inviteId}`,
        recipients: [data.userId],
        tripId,
        text: notificationText.tripInvite(await displayName(db, userId), trip.title),
        buttonText: botText.openApp,
        path: '/',
      });
    }
    return c.json({ status: 'invited' }, 201);
  }

  const token = randomToken();
  const expiresAt = now + LINK_INVITE_TTL_MS;
  await db
    .prepare(
      `INSERT INTO trip_invites (id, trip_id, created_by, token_hash, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .bind(crypto.randomUUID(), tripId, userId, await sha256Hex(token), expiresAt, now)
    .run();
  const body: InviteLink = { url: `https://t.me/${c.env.BOT_USERNAME}?startapp=trip_${token}`, expiresAt };
  return c.json(body, 201);
});

tripRoutes.get('/:id/activity', async (c) => {
  const tripId = c.req.param('id');
  await requireTripMember(c.env.DB, tripId, c.get('userId'));
  const { offset, limit } = readQuery(c, pageQuerySchema);
  const { results } = await c.env.DB.prepare(
    `SELECT a.id, a.action, a.entity_type, a.entity_id, a.details, a.created_at,
            u.id AS actor_id, u.username, u.display_name, u.avatar_url
     FROM activity_log a JOIN users u ON u.id = a.actor_id
     WHERE a.trip_id = ? ORDER BY a.created_at DESC, a.id LIMIT ? OFFSET ?`,
  )
    .bind(tripId, limit + 1, offset)
    .all<{
      id: string;
      action: string;
      entity_type: string;
      entity_id: string;
      details: string | null;
      created_at: number;
      actor_id: string;
      username: string | null;
      display_name: string;
      avatar_url: string | null;
    }>();

  const items: ActivityEntry[] = results.slice(0, limit).map((row) => ({
    id: row.id,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    actor: toUserPublic({ id: row.actor_id, username: row.username, display_name: row.display_name, avatar_url: row.avatar_url }),
    details: row.details ? (JSON.parse(row.details) as Record<string, unknown>) : null,
    createdAt: row.created_at,
  }));
  const body: ActivityPage = { items, nextOffset: results.length > limit ? offset + limit : null };
  return c.json(body);
});
