import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';

dotenv.config();

const DB_PATH = process.env.DB_PATH ?? './data/db.sqlite';

// Ensure the data directory exists before opening the file
fs.mkdirSync(path.dirname(path.resolve(DB_PATH)), { recursive: true });

const db = new Database(DB_PATH);

// WAL mode: strictly better for our pattern (one writer, many reads per turn).
// ponytail: WAL ceiling is cross-process writes on a network filesystem — not applicable here.
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS attributes (
    id         TEXT PRIMARY KEY,
    type       TEXT NOT NULL,
    ops        TEXT NOT NULL,    -- JSON array e.g. '["==","!=",">="]'
    enum_values TEXT,            -- JSON array or NULL
    min_val    REAL,
    max_val    REAL
  );

  CREATE TABLE IF NOT EXISTS segments_catalog (
    key          TEXT PRIMARY KEY,
    sample_count INTEGER NOT NULL DEFAULT 0,
    first_seen_at TEXT NOT NULL,
    last_seen_at  TEXT NOT NULL   -- updated on incremental sync; stale entries can be pruned
  );

  CREATE TABLE IF NOT EXISTS cache_metadata (
    id                       INTEGER PRIMARY KEY CHECK (id = 1),
    segments_cache_timestamp TEXT NOT NULL,
    last_bootstrap_at        TEXT NOT NULL,
    ttl_seconds              INTEGER NOT NULL,
    last_user_watermark      TEXT              -- RFC3339; used as ?since= on incremental sync
  );

  CREATE TABLE IF NOT EXISTS conversations (
    id         TEXT PRIMARY KEY,
    messages   TEXT NOT NULL,   -- JSON blob: OpenAI SDK message array
                                --   role: "user" | "assistant" | "tool"
                                --   tool calls: assistant.tool_calls[]
                                --   tool results: { role: "tool", tool_call_id, content }
    tree_draft TEXT,            -- JSON or NULL until agent first proposes a tree
    status     TEXT NOT NULL CHECK(status IN ('active', 'validated', 'submitted')),
    updated_at TEXT NOT NULL
  );
`);

export default db;
