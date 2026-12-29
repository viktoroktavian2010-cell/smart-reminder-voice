PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL,
  duration_min INTEGER NOT NULL CHECK (duration_min > 0),
  priority INTEGER NOT NULL CHECK (priority BETWEEN 1 AND 4),
  energy TEXT NOT NULL CHECK (energy IN ('low','medium','high')),
  deadline_utc INTEGER, not_before_utc INTEGER,
  reschedule_count INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS busy_events (
  id TEXT PRIMARY KEY, title TEXT NOT NULL,
  start_utc INTEGER NOT NULL, end_utc INTEGER NOT NULL, travel_min INTEGER NOT NULL DEFAULT 0,
  CHECK (end_utc > start_utc)
);

-- Принятые слоты. Закрепление = pinned.
CREATE TABLE IF NOT EXISTS blocks (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, title TEXT NOT NULL, category TEXT NOT NULL,
  start_utc INTEGER NOT NULL, end_utc INTEGER NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL CHECK (source IN ('manual','auto')),
  anchor TEXT NOT NULL CHECK (anchor IN ('floating','fixed')),
  time_zone TEXT NOT NULL,
  CHECK (end_utc > start_utc)
);
CREATE INDEX IF NOT EXISTS blocks_start ON blocks(start_utc);

-- Окна и оценки: кэш, всегда пересчитываемый. Не синхронизируется.
CREATE TABLE IF NOT EXISTS window_cache (
  start_utc INTEGER PRIMARY KEY, end_utc INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('deep','admin','quick')), local_date TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS slot_scores (
  suggestion_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, score REAL NOT NULL,
  reason TEXT NOT NULL, parts_json TEXT NOT NULL, computed_at INTEGER NOT NULL
);

-- Журнал для профиля продуктивности. ТОЛЬКО локально. Сброс: DELETE FROM habit_events.
CREATE TABLE IF NOT EXISTS habit_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, at_utc INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('done','rescheduled','skipped')),
  category TEXT NOT NULL, energy TEXT NOT NULL, time_zone TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dismissed (key TEXT PRIMARY KEY);

CREATE TABLE IF NOT EXISTS history (
  stack TEXT NOT NULL CHECK (stack IN ('undo','redo')), pos INTEGER NOT NULL,
  entry_json TEXT NOT NULL, PRIMARY KEY (stack, pos)
);

-- Только изменения расписания; аналитика привычек сюда не попадает.
CREATE TABLE IF NOT EXISTS outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, op_id TEXT NOT NULL UNIQUE,
  entity_id TEXT NOT NULL, op TEXT NOT NULL CHECK (op IN ('upsert','delete')),
  payload_json TEXT, created_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, sent_at INTEGER
);

CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
