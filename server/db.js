// Database layer: SQLite via better-sqlite3 with versioned, forward-only migrations.
// Every migration runs inside a transaction, and a safety backup is taken before
// any pending migration is applied, so updating the container never loses data.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

const MIGRATIONS = [
  // 1 — initial schema
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);

  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    settings TEXT NOT NULL DEFAULT '{}',
    categories TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );

  CREATE TABLE sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_agent TEXT,
    created_at TEXT NOT NULL,
    last_seen TEXT NOT NULL
  );

  CREATE TABLE groups (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    position REAL NOT NULL DEFAULT 0,
    collapsed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE lists (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    emoji TEXT,
    theme TEXT NOT NULL DEFAULT 'blue',
    is_default INTEGER NOT NULL DEFAULT 0,
    external_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- Every user who can see a list (owner included) has a row here. Group,
  -- position and view options are per member, like in To Do.
  CREATE TABLE list_members (
    list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member',
    group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
    position REAL NOT NULL DEFAULT 0,
    sort_by TEXT,
    sort_dir TEXT NOT NULL DEFAULT 'asc',
    show_completed INTEGER NOT NULL DEFAULT 1,
    joined_at TEXT NOT NULL,
    PRIMARY KEY (list_id, user_id)
  );

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    completed INTEGER NOT NULL DEFAULT 0,
    completed_at TEXT,
    important INTEGER NOT NULL DEFAULT 0,
    due_date TEXT,
    reminder_at TEXT,
    reminder_sent INTEGER NOT NULL DEFAULT 0,
    recurrence TEXT,
    my_day_date TEXT,
    categories TEXT NOT NULL DEFAULT '[]',
    position REAL NOT NULL DEFAULT 0,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL,
    external_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_tasks_list ON tasks(list_id);
  CREATE INDEX idx_tasks_external ON tasks(external_id);
  CREATE INDEX idx_tasks_reminder ON tasks(reminder_sent, reminder_at);

  CREATE TABLE steps (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    completed INTEGER NOT NULL DEFAULT 0,
    position REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_steps_task ON steps(task_id);

  CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_attachments_task ON attachments(task_id);

  CREATE TABLE push_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    keys TEXT NOT NULL,
    user_agent TEXT,
    created_at TEXT NOT NULL
  );
  `,
];

let _db = null;

function open() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.attachmentsDir, { recursive: true });
  const d = new Database(config.dbFile);
  d.pragma('journal_mode = WAL');
  d.pragma('foreign_keys = ON');
  d.pragma('busy_timeout = 5000');
  return d;
}

function currentVersion(d) {
  return d.pragma('user_version', { simple: true });
}

/** Opens the DB and applies pending migrations. Returns pending count (before migrate). */
function init({ beforeMigrate } = {}) {
  _db = open();
  const v = currentVersion(_db);
  const pending = MIGRATIONS.length - v;
  if (pending > 0) {
    if (v > 0 && beforeMigrate) beforeMigrate(v, MIGRATIONS.length);
    for (let i = v; i < MIGRATIONS.length; i++) {
      _db.transaction(() => {
        _db.exec(MIGRATIONS[i]);
        _db.pragma(`user_version = ${i + 1}`);
      })();
      console.log(`[db] applied migration ${i + 1}`);
    }
  }
  if (v > MIGRATIONS.length) {
    console.warn(`[db] database version ${v} is newer than this app (${MIGRATIONS.length}). Did you downgrade?`);
  }
  return pending;
}

function db() {
  if (!_db) throw new Error('DB not initialised');
  return _db;
}

function close() {
  if (_db) { _db.close(); _db = null; }
}

/** Re-open after a restore swapped the file underneath us. */
function reopen() {
  close();
  init();
}

module.exports = { init, db, close, reopen, schemaVersion: () => MIGRATIONS.length };
