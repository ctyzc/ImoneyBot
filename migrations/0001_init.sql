-- I'Money: начальная схема. Деньги — целые числа в минимальных единицах, время — миллисекунды Unix.
-- D1 всегда применяет внешние ключи (PRAGMA foreign_keys = ON).

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  telegram_id INTEGER NOT NULL UNIQUE,
  username TEXT,
  username_lower TEXT,
  display_name TEXT NOT NULL,
  display_name_custom INTEGER NOT NULL DEFAULT 0 CHECK (display_name_custom IN (0, 1)),
  avatar_url TEXT,
  theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('system', 'light', 'dark')),
  accent_color TEXT NOT NULL DEFAULT '#2F80ED',
  notification_preferences TEXT NOT NULL DEFAULT 'all'
    CHECK (notification_preferences IN ('all', 'important', 'off')),
  locale TEXT NOT NULL DEFAULT 'ru',
  sync_revision INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_users_username_lower ON users (username_lower);

-- Состояние доставки сообщений бота; уровень уведомлений хранится в users.notification_preferences.
CREATE TABLE notification_settings (
  user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  bot_started_at INTEGER,
  bot_blocked_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE friend_requests (
  id TEXT PRIMARY KEY,
  sender_id TEXT NOT NULL REFERENCES users (id),
  receiver_id TEXT NOT NULL REFERENCES users (id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'cancelled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (sender_id <> receiver_id)
);
CREATE UNIQUE INDEX idx_friend_requests_pending ON friend_requests (sender_id, receiver_id) WHERE status = 'pending';
CREATE INDEX idx_friend_requests_receiver ON friend_requests (receiver_id, status);
CREATE INDEX idx_friend_requests_sender ON friend_requests (sender_id, status);

CREATE TABLE friendships (
  id TEXT PRIMARY KEY,
  user_id_1 TEXT NOT NULL REFERENCES users (id),
  user_id_2 TEXT NOT NULL REFERENCES users (id),
  created_at INTEGER NOT NULL,
  CHECK (user_id_1 < user_id_2),
  UNIQUE (user_id_1, user_id_2)
);
CREATE INDEX idx_friendships_user_2 ON friendships (user_id_2);

CREATE TABLE friend_invites (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES users (id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  used_by TEXT REFERENCES users (id),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_friend_invites_creator ON friend_invites (creator_id);

CREATE TABLE trips (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES users (id),
  title TEXT NOT NULL,
  destination TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  currency TEXT NOT NULL,
  budget_amount_minor INTEGER CHECK (budget_amount_minor IS NULL OR budget_amount_minor >= 0),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'archived')),
  version INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  CHECK (start_date <= end_date)
);
CREATE INDEX idx_trips_deleted ON trips (deleted_at);

CREATE TABLE trip_members (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id),
  joined_at INTEGER NOT NULL,
  left_at INTEGER,
  UNIQUE (trip_id, user_id)
);
CREATE INDEX idx_trip_members_user ON trip_members (user_id, left_at);

CREATE TABLE trip_invites (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips (id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users (id),
  invited_user_id TEXT REFERENCES users (id),
  token_hash TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'revoked')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  -- Либо приглашение конкретного друга, либо ссылка с токеном.
  CHECK (invited_user_id IS NOT NULL OR token_hash IS NOT NULL)
);
CREATE INDEX idx_trip_invites_trip ON trip_invites (trip_id, status);
CREATE INDEX idx_trip_invites_user ON trip_invites (invited_user_id, status);
CREATE UNIQUE INDEX idx_trip_invites_pending_user ON trip_invites (trip_id, invited_user_id)
  WHERE status = 'pending' AND invited_user_id IS NOT NULL;

CREATE TABLE expenses (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips (id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users (id),
  paid_by TEXT NOT NULL REFERENCES users (id),
  title TEXT NOT NULL,
  description TEXT,
  -- Описание в нижнем регистре для поиска: LIKE и lower() в SQLite понимают регистр только для ASCII.
  search_text TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL CHECK (category IN ('food', 'groceries', 'lodging', 'transport', 'entertainment', 'shopping', 'other')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  split_method TEXT NOT NULL CHECK (split_method IN ('equal', 'selected', 'percent', 'exact')),
  expense_date TEXT NOT NULL,
  expense_time TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  deleted_by TEXT REFERENCES users (id)
);
CREATE INDEX idx_expenses_trip_date ON expenses (trip_id, deleted_at, expense_date DESC, created_at DESC);
CREATE INDEX idx_expenses_trip_paid_by ON expenses (trip_id, paid_by);
CREATE INDEX idx_expenses_trip_category ON expenses (trip_id, category);

CREATE TABLE expense_splits (
  id TEXT PRIMARY KEY,
  expense_id TEXT NOT NULL REFERENCES expenses (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  percent_bp INTEGER CHECK (percent_bp IS NULL OR percent_bp BETWEEN 0 AND 10000),
  UNIQUE (expense_id, user_id)
);
CREATE INDEX idx_expense_splits_user ON expense_splits (user_id);

CREATE TABLE settlements (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips (id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users (id),
  receiver_id TEXT NOT NULL REFERENCES users (id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  settlement_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected', 'cancelled')),
  created_by TEXT NOT NULL REFERENCES users (id),
  confirmed_by TEXT REFERENCES users (id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  CHECK (sender_id <> receiver_id)
);
CREATE INDEX idx_settlements_trip ON settlements (trip_id, status);

CREATE TABLE activity_log (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips (id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES users (id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  details TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_activity_trip ON activity_log (trip_id, created_at DESC);

-- Обработанные updates Telegram: повторная доставка webhook не выполняет команду второй раз.
CREATE TABLE processed_telegram_updates (
  update_id INTEGER PRIMARY KEY,
  processed_at INTEGER NOT NULL
);

-- Защита финансовых операций от повторного выполнения. Строка пишется в той же транзакции, что и сама операция.
CREATE TABLE idempotency_keys (
  user_id TEXT NOT NULL REFERENCES users (id),
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, idempotency_key)
);
CREATE INDEX idx_idempotency_created ON idempotency_keys (created_at);

-- Защита от повторной отправки уведомлений.
CREATE TABLE notification_log (
  dedupe_key TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users (id),
  trip_id TEXT,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (dedupe_key, user_id)
);
CREATE INDEX idx_notification_throttle ON notification_log (user_id, trip_id, type, created_at);

-- Счётчики частых запросов для чувствительных операций.
CREATE TABLE rate_limits (
  bucket TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (bucket, window_start)
);

-- Служебная таблица для условий внутри D1 batch(). Вставка 0 нарушает CHECK и откатывает всю транзакцию;
-- успешная строка удаляется следующим же запросом, поэтому таблица всегда пуста.
CREATE TABLE tx_guard (
  ok INTEGER NOT NULL,
  CONSTRAINT tx_guard_failed CHECK (ok = 1)
);
