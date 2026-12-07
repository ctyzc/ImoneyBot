import { Hono } from 'hono';
import { computeSplit, SplitError, type SplitShare } from '../../shared/finance';
import {
  deleteExpenseSchema,
  expenseInputSchema,
  expenseListQuerySchema,
  updateExpenseSchema,
  type ExpenseInput,
} from '../../shared/schemas';
import type { Expense, ExpensePage, TripMember } from '../../shared/types';
import { toExpense, type ExpenseRow } from '../db/mappers';
import { activeMemberCondition, bumpRevision, guard, isGuardFailure, logActivity } from '../db/tx';
import type { AppContext } from '../env';
import { AppError, errors } from '../errors';
import { readJson, readQuery } from '../lib/validate';
import { requireAuth } from '../middleware/auth';
import { assertNotArchived, loadTripMembers, requireTripMember } from '../services/access';
import { runIdempotent } from '../services/idempotency';
import { queueNotification } from '../services/notifications';
import { botText, notificationText } from '../telegram/messages';

export const expenseRoutes = new Hono<AppContext>();
expenseRoutes.use('*', requireAuth);

function calculateShares(input: ExpenseInput): SplitShare[] {
  try {
    return computeSplit(input.amountMinor, input.split);
  } catch (error) {
    if (error instanceof SplitError) {
      throw new AppError(400, `SPLIT_${error.code}`, 'Доли расхода рассчитаны неверно. Проверьте суммы и проценты.');
    }
    throw error;
  }
}

/** Новые записи — только на действующих участников; бывшие допустимы, если уже были в этом расходе. */
function assertParticipantsAllowed(
  members: TripMember[],
  paidBy: string,
  shares: SplitShare[],
  existing?: { paidBy: string; splitUserIds: string[] },
): void {
  const active = new Set(members.filter((member) => member.leftAt === null).map((member) => member.id));
  const allowed = new Set(active);
  if (existing) {
    allowed.add(existing.paidBy);
    for (const id of existing.splitUserIds) allowed.add(id);
  }
  const invalid = [paidBy, ...shares.map((share) => share.userId)].some((id) => !allowed.has(id));
  if (invalid) throw new AppError(400, 'NOT_TRIP_MEMBER', 'В расходе указан человек, который не участвует в поездке.');
}

function searchText(title: string, description: string | null): string {
  return `${title} ${description ?? ''}`.toLowerCase();
}

function insertSplits(db: D1Database, expenseId: string, shares: SplitShare[]): D1PreparedStatement[] {
  return shares.map((share) =>
    db
      .prepare('INSERT INTO expense_splits (id, expense_id, user_id, amount_minor, percent_bp) VALUES (?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), expenseId, share.userId, share.amountMinor, share.percentBp),
  );
}

async function loadSplits(db: D1Database, expenseIds: string[]): Promise<Map<string, Expense['splits']>> {
  const map = new Map<string, Expense['splits']>();
  if (expenseIds.length === 0) return map;
  const placeholders = expenseIds.map(() => '?').join(',');
  const { results } = await db
    .prepare(
      `SELECT expense_id, user_id, amount_minor, percent_bp FROM expense_splits
       WHERE expense_id IN (${placeholders}) ORDER BY user_id`,
    )
    .bind(...expenseIds)
    .all<{ expense_id: string; user_id: string; amount_minor: number; percent_bp: number | null }>();
  for (const row of results) {
    const list = map.get(row.expense_id) ?? [];
    list.push({ userId: row.user_id, amountMinor: row.amount_minor, percentBp: row.percent_bp });
    map.set(row.expense_id, list);
  }
  return map;
}

async function loadExpense(db: D1Database, tripId: string, expenseId: string): Promise<ExpenseRow> {
  const row = await db
    .prepare('SELECT * FROM expenses WHERE id = ? AND trip_id = ?')
    .bind(expenseId, tripId)
    .first<ExpenseRow>();
  if (!row) throw errors.notFound('Расход не найден.');
  return row;
}

function expenseDetails(row: { title: string; amount_minor: number; category: string; paid_by: string }) {
  return { title: row.title, amountMinor: row.amount_minor, category: row.category, paidBy: row.paid_by };
}

expenseRoutes.get('/:id/expenses', async (c) => {
  const tripId = c.req.param('id');
  const db = c.env.DB;
  await requireTripMember(db, tripId, c.get('userId'));
  const query = readQuery(c, expenseListQuerySchema);

  const where: string[] = ['e.trip_id = ?', query.deleted === '1' ? 'e.deleted_at IS NOT NULL' : 'e.deleted_at IS NULL'];
  const binds: unknown[] = [tripId];
  if (query.from) {
    where.push('e.expense_date >= ?');
    binds.push(query.from);
  }
  if (query.to) {
    where.push('e.expense_date <= ?');
    binds.push(query.to);
  }
  if (query.category) {
    where.push('e.category = ?');
    binds.push(query.category);
  }
  if (query.paidBy) {
    where.push('e.paid_by = ?');
    binds.push(query.paidBy);
  }
  if (query.participant) {
    where.push('EXISTS (SELECT 1 FROM expense_splits s WHERE s.expense_id = e.id AND s.user_id = ?)');
    binds.push(query.participant);
  }
  if (query.q) {
    where.push(`e.search_text LIKE ? ESCAPE '\\'`);
    binds.push(`%${query.q.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`);
  }

  const orderBy = {
    date_desc: 'e.expense_date DESC, e.expense_time DESC, e.created_at DESC',
    date_asc: 'e.expense_date ASC, e.expense_time ASC, e.created_at ASC',
    amount_desc: 'e.amount_minor DESC, e.created_at DESC',
    amount_asc: 'e.amount_minor ASC, e.created_at DESC',
  }[query.sort];

  const whereSql = where.join(' AND ');
  const [rows, count] = await db.batch<Record<string, unknown>>([
    db
      .prepare(`SELECT e.* FROM expenses e WHERE ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
      .bind(...binds, query.limit, query.offset),
    db.prepare(`SELECT COUNT(*) AS total FROM expenses e WHERE ${whereSql}`).bind(...binds),
  ]);

  const expenseRows = rows!.results as unknown as ExpenseRow[];
  const splits = await loadSplits(db, expenseRows.map((row) => row.id));
  const total = (count!.results[0] as { total: number }).total;
  const body: ExpensePage = {
    items: expenseRows.map((row) => toExpense(row, splits.get(row.id) ?? [])),
    total,
    nextOffset: query.offset + expenseRows.length < total ? query.offset + expenseRows.length : null,
  };
  return c.json(body);
});

/** Актуальная версия одного расхода: нужна, чтобы продолжить правку после конфликта. */
expenseRoutes.get('/:id/expenses/:expenseId', async (c) => {
  const tripId = c.req.param('id');
  const expenseId = c.req.param('expenseId');
  const db = c.env.DB;
  await requireTripMember(db, tripId, c.get('userId'));
  const row = await loadExpense(db, tripId, expenseId);
  const splits = await loadSplits(db, [expenseId]);
  return c.json(toExpense(row, splits.get(expenseId) ?? []));
});

expenseRoutes.post('/:id/expenses', async (c) => {
  const userId = c.get('userId');
  const tripId = c.req.param('id');
  const db = c.env.DB;
  const { data, raw } = await readJson(c, expenseInputSchema);

  const trip = await requireTripMember(db, tripId, userId);
  assertNotArchived(trip);

  return runIdempotent(c, `expense.create:${tripId}`, raw, async () => {
    const members = await loadTripMembers(db, tripId);
    const shares = calculateShares(data);
    assertParticipantsAllowed(members, data.paidBy, shares);

    const now = Date.now();
    const expenseId = crypto.randomUUID();
    const row: ExpenseRow = {
      id: expenseId,
      trip_id: tripId,
      created_by: userId,
      paid_by: data.paidBy,
      title: data.title,
      description: data.description,
      category: data.category,
      amount_minor: data.amountMinor,
      split_method: data.split.method,
      expense_date: data.expenseDate,
      expense_time: data.expenseTime,
      version: 1,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };

    return {
      status: 201,
      body: toExpense(row, shares),
      statements: [
        ...guard(db, activeMemberCondition(), tripId, userId),
        db
          .prepare(
            `INSERT INTO expenses (id, trip_id, created_by, paid_by, title, description, search_text, category, amount_minor,
               split_method, expense_date, expense_time, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            expenseId,
            tripId,
            userId,
            data.paidBy,
            data.title,
            data.description,
            searchText(data.title, data.description),
            data.category,
            data.amountMinor,
            data.split.method,
            data.expenseDate,
            data.expenseTime,
            now,
            now,
          ),
        ...insertSplits(db, expenseId, shares),
        bumpRevision(db, tripId, now),
        logActivity(db, {
          tripId,
          actorId: userId,
          action: 'expense.created',
          entityType: 'expense',
          entityId: expenseId,
          details: expenseDetails(row),
          now,
        }),
      ],
      afterCommit: () => {
        const name = (id: string) => members.find((member) => member.id === id)?.displayName ?? '';
        queueNotification(c, {
          type: 'expense_added',
          dedupeKey: `expense:${expenseId}`,
          recipients: members.filter((m) => m.leftAt === null && m.id !== userId).map((m) => m.id),
          tripId,
          text: notificationText.expenseAdded({
            trip: trip.title,
            actor: name(userId),
            title: data.title,
            amountMinor: data.amountMinor,
            currency: trip.currency,
            payer: name(data.paidBy),
            method: data.split.method,
            participantCount: shares.length,
          }),
          buttonText: botText.viewTrip,
          path: `/trips/${tripId}`,
        });
      },
    };
  });
});

expenseRoutes.patch('/:id/expenses/:expenseId', async (c) => {
  const userId = c.get('userId');
  const tripId = c.req.param('id');
  const expenseId = c.req.param('expenseId');
  const db = c.env.DB;
  const { data } = await readJson(c, updateExpenseSchema);

  const trip = await requireTripMember(db, tripId, userId);
  assertNotArchived(trip);

  const current = await loadExpense(db, tripId, expenseId);
  if (current.deleted_at !== null) throw errors.notFound('Расход был удалён.');
  if (current.version !== data.version) throw errors.conflict();

  const members = await loadTripMembers(db, tripId);
  const shares = calculateShares(data);
  const existingSplits = await loadSplits(db, [expenseId]);
  assertParticipantsAllowed(members, data.paidBy, shares, {
    paidBy: current.paid_by,
    splitUserIds: (existingSplits.get(expenseId) ?? []).map((split) => split.userId),
  });

  const now = Date.now();
  const updated: ExpenseRow = {
    ...current,
    paid_by: data.paidBy,
    title: data.title,
    description: data.description,
    category: data.category,
    amount_minor: data.amountMinor,
    split_method: data.split.method,
    expense_date: data.expenseDate,
    expense_time: data.expenseTime,
    version: current.version + 1,
    updated_at: now,
  };

  try {
    await db.batch([
      ...guard(db, activeMemberCondition(), tripId, userId),
      // Проверка версии внутри транзакции: из двух одновременных правок пройдёт только одна.
      ...guard(db, 'EXISTS (SELECT 1 FROM expenses WHERE id = ? AND version = ? AND deleted_at IS NULL)', expenseId, data.version),
      db
        .prepare(
          `UPDATE expenses SET paid_by = ?, title = ?, description = ?, search_text = ?, category = ?, amount_minor = ?, split_method = ?,
             expense_date = ?, expense_time = ?, version = version + 1, updated_at = ?
           WHERE id = ?`,
        )
        .bind(
          data.paidBy,
          data.title,
          data.description,
          searchText(data.title, data.description),
          data.category,
          data.amountMinor,
          data.split.method,
          data.expenseDate,
          data.expenseTime,
          now,
          expenseId,
        ),
      db.prepare('DELETE FROM expense_splits WHERE expense_id = ?').bind(expenseId),
      ...insertSplits(db, expenseId, shares),
      bumpRevision(db, tripId, now),
      logActivity(db, {
        tripId,
        actorId: userId,
        action: 'expense.updated',
        entityType: 'expense',
        entityId: expenseId,
        details: { ...expenseDetails(updated), before: expenseDetails(current) },
        now,
      }),
    ]);
  } catch (error) {
    if (isGuardFailure(error)) throw errors.conflict();
    throw error;
  }

  return c.json(toExpense(updated, shares));
});

expenseRoutes.delete('/:id/expenses/:expenseId', async (c) => {
  const userId = c.get('userId');
  const tripId = c.req.param('id');
  const expenseId = c.req.param('expenseId');
  const db = c.env.DB;
  const { data } = await readJson(c, deleteExpenseSchema);

  const trip = await requireTripMember(db, tripId, userId);
  assertNotArchived(trip);
  const current = await loadExpense(db, tripId, expenseId);
  if (current.deleted_at !== null) throw errors.notFound('Расход уже удалён.');
  if (current.version !== data.version) throw errors.conflict();

  const now = Date.now();
  try {
    await db.batch([
      ...guard(db, activeMemberCondition(), tripId, userId),
      ...guard(db, 'EXISTS (SELECT 1 FROM expenses WHERE id = ? AND version = ? AND deleted_at IS NULL)', expenseId, data.version),
      db
        .prepare('UPDATE expenses SET deleted_at = ?, deleted_by = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .bind(now, userId, now, expenseId),
      bumpRevision(db, tripId, now),
      logActivity(db, {
        tripId,
        actorId: userId,
        action: 'expense.deleted',
        entityType: 'expense',
        entityId: expenseId,
        details: expenseDetails(current),
        now,
      }),
    ]);
  } catch (error) {
    if (isGuardFailure(error)) throw errors.conflict();
    throw error;
  }
  return c.json({ id: expenseId, version: current.version + 1 });
});

expenseRoutes.post('/:id/expenses/:expenseId/restore', async (c) => {
  const userId = c.get('userId');
  const tripId = c.req.param('id');
  const expenseId = c.req.param('expenseId');
  const db = c.env.DB;

  const trip = await requireTripMember(db, tripId, userId);
  assertNotArchived(trip);
  const current = await loadExpense(db, tripId, expenseId);
  if (current.deleted_at === null) return c.json({ id: expenseId, version: current.version });

  const now = Date.now();
  await db.batch([
    ...guard(db, activeMemberCondition(), tripId, userId),
    db
      .prepare('UPDATE expenses SET deleted_at = NULL, deleted_by = NULL, version = version + 1, updated_at = ? WHERE id = ?')
      .bind(now, expenseId),
    bumpRevision(db, tripId, now),
    logActivity(db, {
      tripId,
      actorId: userId,
      action: 'expense.restored',
      entityType: 'expense',
      entityId: expenseId,
      details: expenseDetails(current),
      now,
    }),
  ]);
  return c.json({ id: expenseId, version: current.version + 1 });
});
