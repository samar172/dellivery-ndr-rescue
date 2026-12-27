import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('live','eval')),
  key_enc TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Local mirror of the NDR plus the last known TMS state.
CREATE TABLE IF NOT EXISTS shipments (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  awb TEXT NOT NULL,
  ndr_id TEXT NOT NULL,
  brand TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  attempted_at TEXT NOT NULL,
  ndr_json TEXT NOT NULL,
  ndr_status TEXT NOT NULL DEFAULT 'open',
  opted_out INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, awb)
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  awb TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,           -- unguessable link for the customer chat page
  source TEXT NOT NULL,                 -- poll | webhook | eval | demo | simulated
  language TEXT NOT NULL,
  status TEXT NOT NULL,                 -- see ConversationStatus in services/store.ts
  outcome TEXT,                         -- see Outcome in services/store.ts
  mode TEXT NOT NULL DEFAULT 'bot',     -- bot | human
  assignee TEXT,
  ctx_json TEXT NOT NULL,
  reminder_at TEXT,
  first_reply_at TEXT,
  last_customer_at TEXT,
  last_outbound_at TEXT,
  resolved_at TEXT,
  llm_calls INTEGER NOT NULL DEFAULT 0,
  llm_in INTEGER NOT NULL DEFAULT 0,
  llm_out INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS conv_by_awb ON conversations(tenant_id, awb);
CREATE INDEX IF NOT EXISTS conv_by_status ON conversations(tenant_id, status, updated_at);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  role TEXT NOT NULL,                   -- customer | agent | ops
  text TEXT NOT NULL,
  meta_json TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS msg_by_conv ON messages(conversation_id, id);

-- Per-shipment timeline: everything that happened, whoever did it.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  awb TEXT NOT NULL,
  conversation_id TEXT,
  actor TEXT NOT NULL,                  -- tms | agent | customer | ops:<name> | system
  type TEXT NOT NULL,
  detail TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ev_by_awb ON events(tenant_id, awb, id);

-- Write-ahead outbox. The row id IS the Idempotency-Key, so a retry (or a restart) reuses it.
CREATE TABLE IF NOT EXISTS writes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  awb TEXT NOT NULL,
  conversation_id TEXT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,                 -- pending | done | rejected | superseded
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  next_retry_at TEXT,
  created_at TEXT NOT NULL,
  done_at TEXT
);
CREATE INDEX IF NOT EXISTS wr_by_awb ON writes(tenant_id, awb, action);
CREATE INDEX IF NOT EXISTS wr_pending ON writes(status, next_retry_at);

-- Customer-level opt-out (STOP), kept as a hash so the list itself holds no PII.
CREATE TABLE IF NOT EXISTS opt_outs (
  tenant_id TEXT NOT NULL,
  customer_hash TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, customer_hash)
);

CREATE TABLE IF NOT EXISTS brands (
  brand TEXT PRIMARY KEY,
  config_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pincodes (
  pincode TEXT PRIMARY KEY,
  serviceable INTEGER NOT NULL,
  checked_at TEXT NOT NULL
);
`;

export type Db = Database.Database;

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const d = new Database(path);
  d.pragma('journal_mode = WAL');
  d.pragma('foreign_keys = ON');
  d.exec(SCHEMA);
  return d;
}

export const db: Db = openDb(process.env.VITEST ? ':memory:' : config.DB_PATH);
