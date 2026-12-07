import type { CurrencyCode, SplitMethod, TripStatus } from '../../shared/finance';
import type {
  Expense,
  ExpenseCategory,
  Me,
  NotificationLevel,
  Settlement,
  SettlementStatus,
  ThemePreference,
  Trip,
  UserPublic,
} from '../../shared/types';

export interface UserRow {
  id: string;
  telegram_id: number;
  username: string | null;
  display_name: string;
  avatar_url: string | null;
  theme: ThemePreference;
  accent_color: string;
  notification_preferences: NotificationLevel;
  created_at: number;
  last_seen_at: number | null;
}

export function toUserPublic(row: Pick<UserRow, 'id' | 'username' | 'display_name' | 'avatar_url'>): UserPublic {
  return { id: row.id, username: row.username, displayName: row.display_name, avatarUrl: row.avatar_url };
}

export function toMe(row: UserRow, notificationsActive: boolean, botUsername: string): Me {
  return {
    ...toUserPublic(row),
    telegramId: row.telegram_id,
    theme: row.theme,
    accentColor: row.accent_color,
    notificationLevel: row.notification_preferences,
    notificationsActive,
    botUsername,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
  };
}

export interface TripRow {
  id: string;
  creator_id: string;
  title: string;
  destination: string;
  start_date: string;
  end_date: string;
  currency: CurrencyCode;
  budget_amount_minor: number | null;
  status: TripStatus;
  version: number;
  revision: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export function toTrip(row: TripRow): Trip {
  return {
    id: row.id,
    creatorId: row.creator_id,
    title: row.title,
    destination: row.destination,
    startDate: row.start_date,
    endDate: row.end_date,
    currency: row.currency,
    budgetMinor: row.budget_amount_minor,
    status: row.status,
    version: row.version,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface ExpenseRow {
  id: string;
  trip_id: string;
  created_by: string;
  paid_by: string;
  title: string;
  description: string | null;
  category: ExpenseCategory;
  amount_minor: number;
  split_method: SplitMethod;
  expense_date: string;
  expense_time: string | null;
  version: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export function toExpense(row: ExpenseRow, splits: Expense['splits']): Expense {
  return {
    id: row.id,
    tripId: row.trip_id,
    createdBy: row.created_by,
    paidBy: row.paid_by,
    title: row.title,
    description: row.description,
    category: row.category,
    amountMinor: row.amount_minor,
    splitMethod: row.split_method,
    expenseDate: row.expense_date,
    expenseTime: row.expense_time,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    splits,
  };
}

export interface SettlementRow {
  id: string;
  trip_id: string;
  sender_id: string;
  receiver_id: string;
  amount_minor: number;
  settlement_date: string;
  status: SettlementStatus;
  created_by: string;
  confirmed_by: string | null;
  created_at: number;
  confirmed_at: number | null;
}

export function toSettlement(row: SettlementRow): Settlement {
  return {
    id: row.id,
    tripId: row.trip_id,
    senderId: row.sender_id,
    receiverId: row.receiver_id,
    amountMinor: row.amount_minor,
    settlementDate: row.settlement_date,
    status: row.status,
    createdBy: row.created_by,
    confirmedBy: row.confirmed_by,
    createdAt: row.created_at,
    confirmedAt: row.confirmed_at,
  };
}
