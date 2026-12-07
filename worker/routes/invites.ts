import { Hono } from 'hono';
import type { PendingTripInvite, TripInvitePreview } from '../../shared/types';
import { toUserPublic, type UserRow } from '../db/mappers';
import { bumpRevision, bumpUserSync, guard, isGuardFailure, logActivity } from '../db/tx';
import type { AppContext } from '../env';
import { errors } from '../errors';
import { sha256Hex } from '../lib/crypto';
import { requireAuth } from '../middleware/auth';
import { loadTripMembers } from '../services/access';

export const inviteRoutes = new Hono<AppContext>();
inviteRoutes.use('*', requireAuth);

interface InviteRow {
  id: string;
  trip_id: string;
  created_by: string;
  invited_user_id: string | null;
  title: string;
  destination: string;
  start_date: string;
  end_date: string;
}

const INVITE_SELECT = `SELECT i.id, i.trip_id, i.created_by, i.invited_user_id, t.title, t.destination, t.start_date, t.end_date
  FROM trip_invites i JOIN trips t ON t.id = i.trip_id`;

async function loadLinkInvite(db: D1Database, token: string, now: number): Promise<InviteRow> {
  const row = await db
    .prepare(
      `${INVITE_SELECT} WHERE i.token_hash = ? AND i.status = 'pending' AND i.expires_at > ? AND t.deleted_at IS NULL`,
    )
    .bind(await sha256Hex(token), now)
    .first<InviteRow>();
  if (!row) throw errors.inviteExpired();
  return row;
}

async function isActiveMember(db: D1Database, tripId: string, userId: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS found FROM trip_members WHERE trip_id = ? AND user_id = ? AND left_at IS NULL')
    .bind(tripId, userId)
    .first();
  return row !== null;
}

/** Повторное вступление восстанавливает прежнюю запись: история расходов участника сохраняется. */
function joinStatements(db: D1Database, tripId: string, userId: string, now: number): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `INSERT INTO trip_members (id, trip_id, user_id, joined_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (trip_id, user_id) DO UPDATE SET left_at = NULL`,
      )
      .bind(crypto.randomUUID(), tripId, userId, now),
    bumpRevision(db, tripId, now),
    bumpUserSync(db, userId),
    logActivity(db, { tripId, actorId: userId, action: 'member.joined', entityType: 'member', entityId: userId, now }),
  ];
}

inviteRoutes.get('/trip-invites/pending', async (c) => {
  const now = Date.now();
  const { results } = await c.env.DB.prepare(
    `SELECT i.id, i.trip_id, t.title, t.destination, t.start_date, t.end_date,
            u.id AS inviter_id, u.username, u.display_name, u.avatar_url
     FROM trip_invites i
     JOIN trips t ON t.id = i.trip_id
     JOIN users u ON u.id = i.created_by
     WHERE i.invited_user_id = ? AND i.status = 'pending' AND i.expires_at > ? AND t.deleted_at IS NULL
     ORDER BY i.created_at DESC LIMIT 50`,
  )
    .bind(c.get('userId'), now)
    .all<
      Omit<InviteRow, 'created_by' | 'invited_user_id'> &
        Pick<UserRow, 'username' | 'display_name' | 'avatar_url'> & { inviter_id: string }
    >();
  const invites: PendingTripInvite[] = results.map((row) => ({
    id: row.id,
    tripId: row.trip_id,
    title: row.title,
    destination: row.destination,
    startDate: row.start_date,
    endDate: row.end_date,
    inviter: toUserPublic({ id: row.inviter_id, username: row.username, display_name: row.display_name, avatar_url: row.avatar_url }),
  }));
  return c.json({ invites });
});

inviteRoutes.post('/trip-invites/:id/accept', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const inviteId = c.req.param('id');
  const now = Date.now();
  const invite = await db
    .prepare(
      `${INVITE_SELECT} WHERE i.id = ? AND i.invited_user_id = ? AND i.status = 'pending' AND i.expires_at > ? AND t.deleted_at IS NULL`,
    )
    .bind(inviteId, userId, now)
    .first<InviteRow>();
  if (!invite) throw errors.inviteExpired();

  await db.batch([
    db.prepare(`UPDATE trip_invites SET status = 'accepted' WHERE id = ?`).bind(inviteId),
    ...joinStatements(db, invite.trip_id, userId, now),
  ]);
  return c.json({ tripId: invite.trip_id });
});

inviteRoutes.post('/trip-invites/:id/decline', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const result = await db
    .prepare(`UPDATE trip_invites SET status = 'declined' WHERE id = ? AND invited_user_id = ? AND status = 'pending'`)
    .bind(c.req.param('id'), userId)
    .run();
  if (result.meta.changes === 0) throw errors.inviteExpired();
  await bumpUserSync(db, userId).run();
  return c.json({ ok: true });
});

/** Предпросмотр показывает только общую информацию: финансовые данные доступны после вступления. */
inviteRoutes.get('/invites/:token', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const invite = await loadLinkInvite(db, c.req.param('token'), Date.now());
  const [members, inviter, member] = await Promise.all([
    loadTripMembers(db, invite.trip_id),
    db
      .prepare('SELECT id, username, display_name, avatar_url FROM users WHERE id = ?')
      .bind(invite.created_by)
      .first<Pick<UserRow, 'id' | 'username' | 'display_name' | 'avatar_url'>>(),
    isActiveMember(db, invite.trip_id, userId),
  ]);
  if (!inviter) throw errors.inviteExpired();
  const body: TripInvitePreview = {
    title: invite.title,
    destination: invite.destination,
    startDate: invite.start_date,
    endDate: invite.end_date,
    members: members
      .filter((item) => item.leftAt === null)
      .map(({ id, username, displayName, avatarUrl }) => ({ id, username, displayName, avatarUrl })),
    inviter: toUserPublic(inviter),
    alreadyMember: member,
    // ID поездки нужен для перехода только тому, кто уже в ней состоит.
    tripId: member ? invite.trip_id : null,
  };
  return c.json(body);
});

inviteRoutes.post('/invites/:token/accept', async (c) => {
  const userId = c.get('userId');
  const db = c.env.DB;
  const now = Date.now();
  const invite = await loadLinkInvite(db, c.req.param('token'), now);

  if (await isActiveMember(db, invite.trip_id, userId)) {
    return c.json({ tripId: invite.trip_id, alreadyMember: true });
  }

  try {
    await db.batch([
      ...guard(
        db,
        `EXISTS (SELECT 1 FROM trip_invites i JOIN trips t ON t.id = i.trip_id
          WHERE i.id = ? AND i.status = 'pending' AND i.expires_at > ? AND t.deleted_at IS NULL)`,
        invite.id,
        now,
      ),
      ...joinStatements(db, invite.trip_id, userId, now),
    ]);
  } catch (error) {
    if (isGuardFailure(error)) throw errors.inviteExpired();
    throw error;
  }
  return c.json({ tripId: invite.trip_id, alreadyMember: false });
});
