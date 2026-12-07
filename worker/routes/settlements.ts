import { Hono } from 'hono';
import { createSettlementSchema } from '../../shared/schemas';
import type { Settlement } from '../../shared/types';
import { toSettlement, type SettlementRow } from '../db/mappers';
import { activeMemberCondition, bumpRevision, guard, isGuardFailure, logActivity } from '../db/tx';
import type { AppContext } from '../env';
import { AppError, errors } from '../errors';
import { readJson } from '../lib/validate';
import { requireAuth } from '../middleware/auth';
import { loadTripMembers, requireTripMember } from '../services/access';
import { loadFinance, pickBalances } from '../services/finance';
import { runIdempotent } from '../services/idempotency';
import { queueNotification } from '../services/notifications';
import { botText, notificationText } from '../telegram/messages';

export const settlementRoutes = new Hono<AppContext>();
settlementRoutes.use('*', requireAuth);

settlementRoutes.get('/:id/summary', async (c) => {
  const trip = await requireTripMember(c.env.DB, c.req.param('id'), c.get('userId'));
  return c.json(await loadFinance(c.env.DB, trip));
});

settlementRoutes.get('/:id/balances', async (c) => {
  const trip = await requireTripMember(c.env.DB, c.req.param('id'), c.get('userId'));
  return c.json(pickBalances(await loadFinance(c.env.DB, trip)));
});

/**
 * Перевод, записанный получателем, подтверждён сразу: он и есть тот, кто должен подтвердить.
 * Запись любого другого участника ждёт подтверждения получателя и на балансы не влияет.
 */
settlementRoutes.post('/:id/settlements', async (c) => {
  const userId = c.get('userId');
  const tripId = c.req.param('id');
  const db = c.env.DB;
  const { data, raw } = await readJson(c, createSettlementSchema);
  const trip = await requireTripMember(db, tripId, userId);

  return runIdempotent(c, `settlement.create:${tripId}`, raw, async () => {
    const members = await loadTripMembers(db, tripId);
    const active = new Set(members.filter((member) => member.leftAt === null).map((member) => member.id));
    if (!active.has(data.senderId) || !active.has(data.receiverId)) {
      throw new AppError(400, 'NOT_TRIP_MEMBER', 'Перевод возможен только между действующими участниками поездки.');
    }

    const now = Date.now();
    const id = crypto.randomUUID();
    const autoConfirmed = data.receiverId === userId;
    const settlement: Settlement = {
      id,
      tripId,
      senderId: data.senderId,
      receiverId: data.receiverId,
      amountMinor: data.amountMinor,
      settlementDate: data.settlementDate,
      status: autoConfirmed ? 'confirmed' : 'pending',
      createdBy: userId,
      confirmedBy: autoConfirmed ? userId : null,
      createdAt: now,
      confirmedAt: autoConfirmed ? now : null,
    };

    return {
      status: 201,
      body: settlement,
      statements: [
        ...guard(db, activeMemberCondition(), tripId, userId),
        db
          .prepare(
            `INSERT INTO settlements (id, trip_id, sender_id, receiver_id, amount_minor, settlement_date, status,
               created_by, confirmed_by, created_at, updated_at, confirmed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            tripId,
            data.senderId,
            data.receiverId,
            data.amountMinor,
            data.settlementDate,
            settlement.status,
            userId,
            settlement.confirmedBy,
            now,
            now,
            settlement.confirmedAt,
          ),
        bumpRevision(db, tripId, now),
        logActivity(db, {
          tripId,
          actorId: userId,
          action: autoConfirmed ? 'settlement.confirmed' : 'settlement.created',
          entityType: 'settlement',
          entityId: id,
          details: { senderId: data.senderId, receiverId: data.receiverId, amountMinor: data.amountMinor },
          now,
        }),
      ],
      afterCommit: () => {
        const name = (memberId: string) => members.find((member) => member.id === memberId)?.displayName ?? '';
        if (!autoConfirmed) {
          queueNotification(c, {
            type: 'settlement_request',
            dedupeKey: `settlement-request:${id}`,
            recipients: [data.receiverId],
            tripId,
            text: notificationText.settlementRequest({
              trip: trip.title,
              sender: name(data.senderId),
              amountMinor: data.amountMinor,
              currency: trip.currency,
            }),
            buttonText: botText.viewTrip,
            path: `/trips/${tripId}`,
          });
        } else {
          queueNotification(c, {
            type: 'settlement_confirmed',
            dedupeKey: `settlement-confirmed:${id}`,
            recipients: [data.senderId],
            tripId,
            text: notificationText.settlementConfirmed({
              trip: trip.title,
              receiver: name(data.receiverId),
              amountMinor: data.amountMinor,
              currency: trip.currency,
            }),
            buttonText: botText.viewTrip,
            path: `/trips/${tripId}`,
          });
        }
      },
    };
  });
});

async function loadSettlement(db: D1Database, tripId: string, id: string): Promise<SettlementRow> {
  const row = await db
    .prepare('SELECT * FROM settlements WHERE id = ? AND trip_id = ?')
    .bind(id, tripId)
    .first<SettlementRow>();
  if (!row) throw errors.notFound('Перевод не найден.');
  return row;
}

settlementRoutes.post('/:id/settlements/:settlementId/confirm', async (c) => {
  const userId = c.get('userId');
  const tripId = c.req.param('id');
  const settlementId = c.req.param('settlementId');
  const db = c.env.DB;
  const trip = await requireTripMember(db, tripId, userId);
  const row = await loadSettlement(db, tripId, settlementId);

  if (row.receiver_id !== userId) throw errors.forbidden('Подтвердить перевод может только его получатель.');
  if (row.status === 'confirmed') return c.json(toSettlement(row));
  if (row.status !== 'pending') throw errors.conflict();

  const now = Date.now();
  try {
    await db.batch([
      ...guard(db, `EXISTS (SELECT 1 FROM settlements WHERE id = ? AND status = 'pending')`, settlementId),
      db
        .prepare(
          `UPDATE settlements SET status = 'confirmed', confirmed_by = ?, confirmed_at = ?, updated_at = ? WHERE id = ?`,
        )
        .bind(userId, now, now, settlementId),
      bumpRevision(db, tripId, now),
      logActivity(db, {
        tripId,
        actorId: userId,
        action: 'settlement.confirmed',
        entityType: 'settlement',
        entityId: settlementId,
        details: { senderId: row.sender_id, receiverId: row.receiver_id, amountMinor: row.amount_minor },
        now,
      }),
    ]);
  } catch (error) {
    if (isGuardFailure(error)) throw errors.conflict();
    throw error;
  }

  const members = await loadTripMembers(db, tripId);
  queueNotification(c, {
    type: 'settlement_confirmed',
    dedupeKey: `settlement-confirmed:${settlementId}`,
    recipients: [row.sender_id],
    tripId,
    text: notificationText.settlementConfirmed({
      trip: trip.title,
      receiver: members.find((member) => member.id === userId)?.displayName ?? '',
      amountMinor: row.amount_minor,
      currency: trip.currency,
    }),
    buttonText: botText.viewTrip,
    path: `/trips/${tripId}`,
  });

  return c.json({ ...toSettlement(row), status: 'confirmed', confirmedBy: userId, confirmedAt: now });
});

settlementRoutes.post('/:id/settlements/:settlementId/reject', async (c) => {
  const userId = c.get('userId');
  const tripId = c.req.param('id');
  const settlementId = c.req.param('settlementId');
  const db = c.env.DB;
  await requireTripMember(db, tripId, userId);
  const row = await loadSettlement(db, tripId, settlementId);

  if (row.receiver_id !== userId) throw errors.forbidden('Отклонить перевод может только его получатель.');
  if (row.status !== 'pending') throw errors.conflict();

  const now = Date.now();
  try {
    await db.batch([
      ...guard(db, `EXISTS (SELECT 1 FROM settlements WHERE id = ? AND status = 'pending')`, settlementId),
      db.prepare(`UPDATE settlements SET status = 'rejected', updated_at = ? WHERE id = ?`).bind(now, settlementId),
      bumpRevision(db, tripId, now),
      logActivity(db, {
        tripId,
        actorId: userId,
        action: 'settlement.rejected',
        entityType: 'settlement',
        entityId: settlementId,
        details: { senderId: row.sender_id, receiverId: row.receiver_id, amountMinor: row.amount_minor },
        now,
      }),
    ]);
  } catch (error) {
    if (isGuardFailure(error)) throw errors.conflict();
    throw error;
  }
  return c.json({ ...toSettlement(row), status: 'rejected' });
});

/**
 * Неподтверждённый перевод может отменить любая его сторона или автор записи.
 * Подтверждённый влияет на балансы, поэтому отменить его может только получатель.
 */
settlementRoutes.delete('/:id/settlements/:settlementId', async (c) => {
  const userId = c.get('userId');
  const tripId = c.req.param('id');
  const settlementId = c.req.param('settlementId');
  const db = c.env.DB;
  await requireTripMember(db, tripId, userId);
  const row = await loadSettlement(db, tripId, settlementId);

  const allowed =
    row.status === 'confirmed'
      ? row.receiver_id === userId
      : row.status === 'pending' && [row.sender_id, row.receiver_id, row.created_by].includes(userId);
  if (!allowed) throw errors.forbidden('Отменить этот перевод нельзя.');

  const now = Date.now();
  try {
    await db.batch([
      ...guard(db, 'EXISTS (SELECT 1 FROM settlements WHERE id = ? AND status = ?)', settlementId, row.status),
      db.prepare(`UPDATE settlements SET status = 'cancelled', updated_at = ? WHERE id = ?`).bind(now, settlementId),
      bumpRevision(db, tripId, now),
      logActivity(db, {
        tripId,
        actorId: userId,
        action: 'settlement.cancelled',
        entityType: 'settlement',
        entityId: settlementId,
        details: { senderId: row.sender_id, receiverId: row.receiver_id, amountMinor: row.amount_minor },
        now,
      }),
    ]);
  } catch (error) {
    if (isGuardFailure(error)) throw errors.conflict();
    throw error;
  }
  return c.json({ ...toSettlement(row), status: 'cancelled' });
});
