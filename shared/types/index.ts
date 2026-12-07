import type { CurrencyCode, MemberBalance, SplitMethod, Transfer, TripStatus } from '../finance';

export type ThemePreference = 'system' | 'light' | 'dark';
export type NotificationLevel = 'all' | 'important' | 'off';

export const EXPENSE_CATEGORIES = ['food', 'groceries', 'lodging', 'transport', 'entertainment', 'shopping', 'other'] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export interface UserPublic {
  id: string;
  username: string | null;
  displayName: string;
  avatarUrl: string | null;
}

export interface Me extends UserPublic {
  telegramId: number;
  theme: ThemePreference;
  accentColor: string;
  notificationLevel: NotificationLevel;
  /** Бот может писать пользователю: диалог начат и бот не заблокирован. */
  notificationsActive: boolean;
  botUsername: string;
  createdAt: number;
  lastSeenAt: number | null;
}

export interface AuthResponse {
  token: string;
  expiresAt: number;
  me: Me;
  startParam: string | null;
}

export interface Trip {
  id: string;
  creatorId: string;
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
  currency: CurrencyCode;
  budgetMinor: number | null;
  status: TripStatus;
  version: number;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface TripMember extends UserPublic {
  joinedAt: number;
  leftAt: number | null;
}

export interface TripCard extends Trip {
  members: UserPublic[];
  totalSpentMinor: number;
}

export interface TripDetails {
  trip: Trip;
  /** Все, кто когда-либо участвовал: бывшие участники нужны для истории расходов. */
  members: TripMember[];
}

export interface ExpenseSplitDto {
  userId: string;
  amountMinor: number;
  percentBp: number | null;
}

export interface Expense {
  id: string;
  tripId: string;
  createdBy: string;
  paidBy: string;
  title: string;
  description: string | null;
  category: ExpenseCategory;
  amountMinor: number;
  splitMethod: SplitMethod;
  expenseDate: string;
  expenseTime: string | null;
  version: number;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  splits: ExpenseSplitDto[];
}

export interface ExpensePage {
  items: Expense[];
  total: number;
  nextOffset: number | null;
}

export type SettlementStatus = 'pending' | 'confirmed' | 'rejected' | 'cancelled';

export interface Settlement {
  id: string;
  tripId: string;
  senderId: string;
  receiverId: string;
  amountMinor: number;
  settlementDate: string;
  status: SettlementStatus;
  createdBy: string;
  confirmedBy: string | null;
  createdAt: number;
  confirmedAt: number | null;
}

export interface CategoryStat {
  category: ExpenseCategory;
  amountMinor: number;
  count: number;
}

export interface BalancesResponse {
  balances: MemberBalance[];
  transfers: Transfer[];
  settlements: Settlement[];
  /** false, если сумма балансов не равна нулю: признак повреждённых данных. */
  consistent: boolean;
}

export interface TripSummary extends BalancesResponse {
  currency: CurrencyCode;
  revision: number;
  totalSpentMinor: number;
  budgetMinor: number | null;
  remainingMinor: number | null;
  /** Процент использования бюджета в базисных пунктах; может превышать 10000. */
  budgetUsedBp: number | null;
  overBudget: boolean;
  categories: CategoryStat[];
}

export interface ActivityEntry {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  actor: UserPublic;
  details: Record<string, unknown> | null;
  createdAt: number;
}

export interface ActivityPage {
  items: ActivityEntry[];
  nextOffset: number | null;
}

export interface FriendsResponse {
  friends: UserPublic[];
}

export interface FriendRequestDto {
  id: string;
  user: UserPublic;
  createdAt: number;
}

export interface FriendRequestsResponse {
  incoming: FriendRequestDto[];
  outgoing: FriendRequestDto[];
}

export interface UserSearchResult extends UserPublic {
  relation: 'none' | 'friend' | 'incoming' | 'outgoing';
}

export interface InviteLink {
  url: string;
  expiresAt: number;
}

export interface FriendInvitePreview {
  inviter: UserPublic;
  expiresAt: number;
  alreadyFriends: boolean;
  isOwnInvite: boolean;
}

export interface TripInvitePreview {
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
  members: UserPublic[];
  inviter: UserPublic;
  alreadyMember: boolean;
  tripId: string | null;
}

export interface PendingTripInvite {
  id: string;
  tripId: string;
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
  inviter: UserPublic;
}

export interface SyncState {
  /** Меняется при изменении любой поездки пользователя. */
  trips: string;
  /** Меняется при событиях, адресованных лично пользователю (заявки, приглашения). */
  personal: number;
}

export interface TripRevision {
  revision: number;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}
