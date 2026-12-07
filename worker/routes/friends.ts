import { Hono, type Context } from 'hono';
import { friendRequestSchema, userSearchQuerySchema } from '../../shared/schemas';
import type {
  FriendInvitePreview,
  FriendRequestsResponse,
  FriendsResponse,
  InviteLink,
  UserPublic,
  UserSearchResult,
} from '../../shared/types';
import { toUserPublic, type UserRow } from '../db/mappers';
import { bumpUserSync, guard, isGuardFailure } from '../db/tx';
import type { AppContext } from '../env';
import { AppError, errors } from '../errors';
import { randomToken, sha256Hex } from '../lib/crypto';
import { readJson, readQuery } from '../lib/validate';
import { requireAuth } from '../middleware/auth';
import { queueNotification } from '../services/notifications';
import { checkPersistentLimit } from '../services/rateLimit';
import { botText, notificationText } from '../telegram/messages';

const FRIEND_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type PublicRow = Pick<UserRow, 'id' | 'username' | 'display_name' | 'avatar_url'>;
const PUBLIC_COLUMNS = 'u.id, u.username, u.display_name, u.avatar_url';

export const friendRoutes = new Hono<AppContext>();
friendRoutes.use('*', requireAuth);

function orderedPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

function insertFriendship(db: D1Database, a: string, b: string, now: number): D1PreparedStatement {
  const [first, second] = orderedPair(a, b);
  return db
    .prepare('INSERT OR IGNORE INTO friendships (id, user_id_1, user_id_2, created_at) VALUES (?, ?, ?, ?)')
    .bind(crypto.randomUUID(), first, second, now);
}

async function areFriends(db: D1Database, a: string, b: string): Promise<boolean> {
  const [first, second] = orderedPair(a, b);
  const row = await db
    .prepare('SELECT 1 AS found FROM friendships WHERE user_id_1 = ? AND user_id_2 = ?')
    .bind(first, second)
    .first();
  return row !== null;
}

async function loadPublicUser(db: D1Database, id: string): Promise<UserPublic | null> {
  const row = await db.prepare(`SELECT ${PUBLIC_COLUMNS} FROM users u WHERE u.id = ?`).bind(id).first<PublicRow>();
  return row ? toUserPublic(row) : null;
}

function notifyFriendAccepted(c: Context<AppContext>, requesterId: string, accepter: UserPublic, dedupe: string): void {
  queueNotification(c, {
    type: 'friend_accepted',
    dedupeKey: dedupe,
    recipients: [requesterId],
    text: notificationText.friendAccepted(accepter.displayName),
    buttonText: botText.openFriends,
    path: '/friends',
  });
}

friendRoutes.get('/friends', async (c) => {
  const userId = c.get('userId');
  const { results } = await c.env.DB.prepare(
    `SELECT ${PUBLIC_COLUMNS} FROM friendships f
     JOIN users u ON u.id = CASE WHEN f.user_id_1 = ?1 THEN f.user_id_2 ELSE f.user_id_1 END
     WHERE f.user_id_1 = ?1 OR f.user_id_2 = ?1
     ORDER BY u.display_name COLLATE NOCASE LIMIT 500`,
  )
    .bind(userId)
    .all<PublicRow>();
  const body: FriendsResponse = { friends: results.map(toUserPublic) };
  return c.json(body);
});

friendRoutes.get('/users/search', async (c) => {
  const userId = c.get('userId');
  const { q } = readQuery(c, userSearchQuerySchema);
  await checkPersistentLimit(c.env.DB, `search:${userId}`, 30, 60);

  const username = q.replace(/^@/, '').toLowerCase();
  if (!/^[a-z0-9_]{2,}$/.test(username)) return c.json({ users: [] });

  const { results } = await c.env.DB.prepare(
    `SELECT ${PUBLIC_COLUMNS},
       EXISTS (SELECT 1 FROM friendships f WHERE f.user_id_1 = MIN(u.id, ?1) AND f.user_id_2 = MAX(u.id, ?1)) AS is_friend,
       EXISTS (SELECT 1 FROM friend_requests r WHERE r.sender_id = u.id AND r.receiver_id = ?1 AND r.status = 'pending') AS incoming,
       EXISTS (SELECT 1 FROM friend_requests r WHERE r.sender_id = ?1 AND r.receiver_id = u.id AND r.status = 'pending') AS outgoing
     FROM users u
     WHERE u.username_lower >= ?2 AND u.username_lower < ?3 AND u.id <> ?1
     ORDER BY u.username_lower LIMIT 10`,
  )
    .bind(userId, username, `${username}\u{10FFFF}`)
    .all<PublicRow & { is_friend: number; incoming: number; outgoing: number }>();

  const users: UserSearchResult[] = results.map((row) => ({
    ...toUserPublic(row),
    relation: row.is_friend ? 'friend' : row.incoming ? 'incoming' : row.outgoing ? 'outgoing' : 'none',
  }));
  return c.json({ users });
});

friendRoutes.post('/friends/requests', async (c) => {
  const userId = c.get('userId');
  const { data } = await readJson(c, friendRequestSchema);
  if (data.userId === userId) throw errors.validation();
  await checkPersistentLimit(c.env.DB, `friend-request:${userId}`, 30, 3600);

  const db = c.env.DB;
  const [target, me] = await Promise.all([loadPublicUser(db, data.userId), loadPublicUser(db, userId)]);
  if (!target || !me) throw new AppError(404, 'USER_NOT_FOUND', 'Пользователь пока не запускал I\'Money.');
  if (await areFriends(db, userId, target.id)) {
    throw new AppError(409, 'ALREADY_FRIENDS', 'Вы уже друзья.');
  }

  const now = Date.now();

  // Встречная заявка: оба хотят дружить, подтверждение не нужно.
  const reverse = await db
    .prepare(`SELECT id FROM friend_requests WHERE sender_id = ? AND receiver_id = ? AND status = 'pending'`)
    .bind(target.id, userId)
    .first<{ id: string }>();
  if (reverse) {
    await db.batch([
      db.prepare(`UPDATE friend_requests SET status = 'accepted', updated_at = ? WHERE id = ?`).bind(now, reverse.id),
      insertFriendship(db, userId, target.id, now),
      bumpUserSync(db, target.id),
      bumpUserSync(db, userId),
    ]);
    notifyFriendAccepted(c, target.id, me, `friend-accepted:${reverse.id}`);
    return c.json({ status: 'accepted' });
  }

  const id = crypto.randomUUID();
  const inserted = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO friend_requests (id, sender_id, receiver_id, status, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', ?, ?)`,
      )
      .bind(id, userId, target.id, now, now),
    bumpUserSync(db, target.id),
  ]);
  if (inserted[0]!.meta.changes === 0) return c.json({ status: 'pending' });

  queueNotification(c, {
    type: 'friend_request',
    dedupeKey: `friend-request:${id}`,
    recipients: [target.id],
    text: notificationText.friendRequest(me.displayName),
    buttonText: botText.openFriends,
    path: '/friends',
  });
  return c.json({ status: 'pending', id }, 201);
});

friendRoutes.get('/friends/requests', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const [incoming, outgoing] = await db.batch<PublicRow & { request_id: string; created_at: number }>([
    db
      .prepare(
        `SELECT r.id AS request_id, r.created_at, ${PUBLIC_COLUMNS} FROM friend_requests r
         JOIN users u ON u.id = r.sender_id
         WHERE r.receiver_id = ? AND r.status = 'pending' ORDER BY r.created_at DESC LIMIT 100`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT r.id AS request_id, r.created_at, ${PUBLIC_COLUMNS} FROM friend_requests r
         JOIN users u ON u.id = r.receiver_id
         WHERE r.sender_id = ? AND r.status = 'pending' ORDER BY r.created_at DESC LIMIT 100`,
      )
      .bind(userId),
  ]);
  const map = (row: PublicRow & { request_id: string; created_at: number }) => ({
    id: row.request_id,
    user: toUserPublic(row),
    createdAt: row.created_at,
  });
  const body: FriendRequestsResponse = {
    incoming: incoming!.results.map(map),
    outgoing: outgoing!.results.map(map),
  };
  return c.json(body);
});

friendRoutes.post('/friends/requests/:id/accept', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const id = c.req.param('id');
  const request = await db
    .prepare(`SELECT sender_id FROM friend_requests WHERE id = ? AND receiver_id = ? AND status = 'pending'`)
    .bind(id, userId)
    .first<{ sender_id: string }>();
  if (!request) throw errors.notFound('Заявка не найдена.');

  const now = Date.now();
  await db.batch([
    db.prepare(`UPDATE friend_requests SET status = 'accepted', updated_at = ? WHERE id = ?`).bind(now, id),
    insertFriendship(db, userId, request.sender_id, now),
    bumpUserSync(db, request.sender_id),
    bumpUserSync(db, userId),
  ]);
  const me = await loadPublicUser(db, userId);
  if (me) notifyFriendAccepted(c, request.sender_id, me, `friend-accepted:${id}`);
  return c.json({ status: 'accepted' });
});

friendRoutes.post('/friends/requests/:id/reject', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const id = c.req.param('id');
  const request = await db
    .prepare(`SELECT sender_id FROM friend_requests WHERE id = ? AND receiver_id = ? AND status = 'pending'`)
    .bind(id, userId)
    .first<{ sender_id: string }>();
  if (!request) throw errors.notFound('Заявка не найдена.');
  await db.batch([
    db.prepare(`UPDATE friend_requests SET status = 'rejected', updated_at = ? WHERE id = ?`).bind(Date.now(), id),
    bumpUserSync(db, request.sender_id),
  ]);
  return c.json({ status: 'rejected' });
});

friendRoutes.delete('/friends/requests/:id', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const id = c.req.param('id');
  const request = await db
    .prepare(`SELECT receiver_id FROM friend_requests WHERE id = ? AND sender_id = ? AND status = 'pending'`)
    .bind(id, userId)
    .first<{ receiver_id: string }>();
  if (!request) throw errors.notFound('Заявка не найдена.');
  await db.batch([
    db.prepare(`UPDATE friend_requests SET status = 'cancelled', updated_at = ? WHERE id = ?`).bind(Date.now(), id),
    bumpUserSync(db, request.receiver_id),
  ]);
  return c.json({ status: 'cancelled' });
});

/** Удаление из друзей не затрагивает совместные поездки и расходы. */
friendRoutes.delete('/friends/:id', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const other = c.req.param('id');
  const [first, second] = orderedPair(userId, other);
  const result = await db
    .prepare('DELETE FROM friendships WHERE user_id_1 = ? AND user_id_2 = ?')
    .bind(first, second)
    .run();
  if (result.meta.changes === 0) throw errors.notFound('Этого пользователя нет в друзьях.');
  await bumpUserSync(db, other).run();
  return c.json({ ok: true });
});

friendRoutes.post('/friends/invites', async (c) => {
  const userId = c.get('userId');
  await checkPersistentLimit(c.env.DB, `friend-invite:${userId}`, 30, 3600);
  const token = randomToken();
  const now = Date.now();
  const expiresAt = now + FRIEND_INVITE_TTL_MS;
  await c.env.DB.prepare(
    'INSERT INTO friend_invites (id, creator_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(crypto.randomUUID(), userId, await sha256Hex(token), expiresAt, now)
    .run();
  const body: InviteLink = {
    url: `https://t.me/${c.env.BOT_USERNAME}?startapp=friend_${token}`,
    expiresAt,
  };
  return c.json(body, 201);
});

interface FriendInviteRow {
  id: string;
  creator_id: string;
  expires_at: number;
  used_at: number | null;
}

async function loadValidFriendInvite(db: D1Database, token: string): Promise<FriendInviteRow> {
  const row = await db
    .prepare('SELECT id, creator_id, expires_at, used_at FROM friend_invites WHERE token_hash = ?')
    .bind(await sha256Hex(token))
    .first<FriendInviteRow>();
  if (!row || row.used_at !== null || row.expires_at <= Date.now()) throw errors.inviteExpired();
  return row;
}

friendRoutes.get('/friend-invites/:token', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const invite = await loadValidFriendInvite(db, c.req.param('token'));
  const inviter = await loadPublicUser(db, invite.creator_id);
  if (!inviter) throw errors.inviteExpired();
  const body: FriendInvitePreview = {
    inviter,
    expiresAt: invite.expires_at,
    alreadyFriends: inviter.id !== userId && (await areFriends(db, userId, inviter.id)),
    isOwnInvite: inviter.id === userId,
  };
  return c.json(body);
});

friendRoutes.post('/friend-invites/:token/accept', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const invite = await loadValidFriendInvite(db, c.req.param('token'));
  if (invite.creator_id === userId) {
    throw new AppError(400, 'OWN_INVITE', 'Это ваша собственная ссылка. Отправьте её другу.');
  }
  const now = Date.now();
  try {
    await db.batch([
      // Ссылка одноразовая: при одновременном использовании пройдёт только первый запрос.
      ...guard(db, 'EXISTS (SELECT 1 FROM friend_invites WHERE id = ? AND used_at IS NULL AND expires_at > ?)', invite.id, now),
      db.prepare('UPDATE friend_invites SET used_at = ?, used_by = ? WHERE id = ?').bind(now, userId, invite.id),
      insertFriendship(db, userId, invite.creator_id, now),
      bumpUserSync(db, invite.creator_id),
      bumpUserSync(db, userId),
    ]);
  } catch (error) {
    if (isGuardFailure(error)) throw errors.inviteExpired();
    throw error;
  }
  const me = await loadPublicUser(db, userId);
  if (me) notifyFriendAccepted(c, invite.creator_id, me, `friend-invite:${invite.id}`);
  return c.json({ status: 'accepted' });
});
