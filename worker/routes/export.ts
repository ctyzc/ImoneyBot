import { Hono } from 'hono';
import { minorToInput } from '../../shared/finance';
import type { Trip, TripMember } from '../../shared/types';
import { toSettlement, type ExpenseRow, type SettlementRow } from '../db/mappers';
import type { AppContext } from '../env';
import { AppError, errors } from '../errors';
import { requireAuth } from '../middleware/auth';
import { loadTripMembers, requireTripMember } from '../services/access';
import { createExportToken, verifyExportToken } from '../services/session';

export const exportRoutes = new Hono<AppContext>();

const FORMATS = new Set(['csv', 'json']);

exportRoutes.post('/:id/export-link', requireAuth, async (c) => {
  const userId = c.get('userId');
  const tripId = c.req.param('id');
  const format = c.req.query('format') ?? '';
  if (!FORMATS.has(format)) throw errors.validation();
  await requireTripMember(c.env.DB, tripId, userId);
  const token = await createExportToken(c.env.SESSION_SECRET, userId, tripId, format);
  const url = new URL(c.req.url);
  return c.json({
    url: `${url.origin}/api/trips/${tripId}/export?format=${format}&token=${encodeURIComponent(token)}`,
    fileName: `imoney-${tripId.slice(0, 8)}.${format}`,
  });
});

/** Доступ проверяется заново: подпись ссылки не заменяет членство в поездке. */
exportRoutes.get('/:id/export', async (c) => {
  const tripId = c.req.param('id');
  const format = c.req.query('format') ?? '';
  const token = c.req.query('token') ?? '';
  if (!FORMATS.has(format)) throw errors.validation();
  const userId = await verifyExportToken(c.env.SESSION_SECRET, token, tripId, format);
  if (!userId) throw new AppError(401, 'EXPORT_LINK_EXPIRED', 'Ссылка на экспорт устарела. Запросите её снова.');

  const db = c.env.DB;
  const trip = await requireTripMember(db, tripId, userId);
  const members = await loadTripMembers(db, tripId);
  const [expensesResult, splitsResult, settlementsResult] = await db.batch<Record<string, unknown>>([
    db.prepare('SELECT * FROM expenses WHERE trip_id = ? AND deleted_at IS NULL ORDER BY expense_date, created_at').bind(tripId),
    db
      .prepare(
        `SELECT s.expense_id, s.user_id, s.amount_minor, s.percent_bp FROM expense_splits s
         JOIN expenses e ON e.id = s.expense_id WHERE e.trip_id = ? AND e.deleted_at IS NULL`,
      )
      .bind(tripId),
    db.prepare('SELECT * FROM settlements WHERE trip_id = ? ORDER BY settlement_date, created_at').bind(tripId),
  ]);

  const expenses = expensesResult!.results as unknown as ExpenseRow[];
  const splits = splitsResult!.results as unknown as {
    expense_id: string;
    user_id: string;
    amount_minor: number;
    percent_bp: number | null;
  }[];
  const settlements = (settlementsResult!.results as unknown as SettlementRow[]).map(toSettlement);

  const fileName = `imoney-${tripId.slice(0, 8)}.${format}`;
  const headers = {
    'Content-Disposition': `attachment; filename="${fileName}"`,
    // Заголовок требуется методу WebApp.downloadFile в веб-версии Telegram.
    'Access-Control-Allow-Origin': 'https://web.telegram.org',
    'Cache-Control': 'no-store',
  };

  if (format === 'json') {
    const payload = {
      exportedAt: new Date().toISOString(),
      trip,
      members,
      expenses: expenses.map((row) => ({
        ...row,
        splits: splits.filter((split) => split.expense_id === row.id),
      })),
      settlements,
    };
    return new Response(JSON.stringify(payload, null, 2), {
      headers: { ...headers, 'Content-Type': 'application/json; charset=UTF-8' },
    });
  }

  return new Response(buildCsv(trip, members, expenses, splits, settlements), {
    headers: { ...headers, 'Content-Type': 'text/csv; charset=UTF-8' },
  });
});

function csvCell(value: string | number | null): string {
  let text = value === null ? '' : String(value);
  // Защита от CSV-инъекций: Excel выполняет ячейки, начинающиеся с этих символов.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvRow(cells: (string | number | null)[]): string {
  return cells.map(csvCell).join(',');
}

function buildCsv(
  trip: Trip,
  members: TripMember[],
  expenses: ExpenseRow[],
  splits: { expense_id: string; user_id: string; amount_minor: number; percent_bp: number | null }[],
  settlements: ReturnType<typeof toSettlement>[],
): string {
  const name = (id: string) => members.find((member) => member.id === id)?.displayName ?? id;
  const money = (minor: number) => minorToInput(minor, trip.currency);
  const lines: string[] = [];

  lines.push(csvRow(['Поездка', trip.title]));
  lines.push(csvRow(['Назначение', trip.destination]));
  lines.push(csvRow(['Даты', `${trip.startDate} — ${trip.endDate}`]));
  lines.push(csvRow(['Валюта', trip.currency]));
  lines.push('');

  lines.push('Расходы');
  lines.push(csvRow(['ID', 'Дата', 'Время', 'Описание', 'Категория', 'Сумма', 'Оплатил', 'Способ деления', 'Комментарий']));
  for (const row of expenses) {
    lines.push(
      csvRow([
        row.id,
        row.expense_date,
        row.expense_time,
        row.title,
        row.category,
        money(row.amount_minor),
        name(row.paid_by),
        row.split_method,
        row.description,
      ]),
    );
  }
  lines.push('');

  lines.push('Доли');
  lines.push(csvRow(['ID расхода', 'Участник', 'Сумма доли', 'Процент']));
  for (const split of splits) {
    lines.push(
      csvRow([
        split.expense_id,
        name(split.user_id),
        money(split.amount_minor),
        split.percent_bp === null ? null : (split.percent_bp / 100).toFixed(2),
      ]),
    );
  }
  lines.push('');

  lines.push('Компенсации');
  lines.push(csvRow(['ID', 'Дата', 'Отправитель', 'Получатель', 'Сумма', 'Статус']));
  for (const item of settlements) {
    lines.push(
      csvRow([item.id, item.settlementDate, name(item.senderId), name(item.receiverId), money(item.amountMinor), item.status]),
    );
  }

  // BOM нужен, чтобы Excel правильно определил UTF-8.
  return `﻿${lines.join('\r\n')}\r\n`;
}
