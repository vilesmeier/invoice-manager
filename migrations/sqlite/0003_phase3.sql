-- 0003_phase3: 邮箱导入、发票来源、API Token（MCP）

ALTER TABLE invoices ADD COLUMN source TEXT NOT NULL DEFAULT 'upload';
ALTER TABLE invoices ADD COLUMN source_meta_json TEXT;

CREATE TABLE mail_accounts (
  id                TEXT PRIMARY KEY,
  workspace_id      TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  host              TEXT NOT NULL,
  port              INTEGER NOT NULL,
  secure            INTEGER NOT NULL DEFAULT 1,
  username          TEXT NOT NULL,
  password_cipher   TEXT NOT NULL,
  folder            TEXT NOT NULL DEFAULT 'INBOX',
  enabled           INTEGER NOT NULL DEFAULT 1,
  status            TEXT NOT NULL DEFAULT 'idle',
  last_error        TEXT,
  interval_minutes  INTEGER NOT NULL DEFAULT 15,
  start_mode        TEXT NOT NULL DEFAULT 'now' CHECK (start_mode IN ('now', 'days', 'all')),
  start_days        INTEGER,
  last_sync_at      TEXT,
  next_sync_at      TEXT,
  created_by        TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE UNIQUE INDEX mail_accounts_ws_uq ON mail_accounts (workspace_id);

CREATE TABLE mail_sync_state (
  account_id   TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
  folder       TEXT NOT NULL,
  uidvalidity  TEXT,
  last_uid     INTEGER NOT NULL DEFAULT 0,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (account_id, folder)
);

CREATE TABLE mail_messages (
  id                TEXT PRIMARY KEY,
  workspace_id      TEXT NOT NULL,
  account_id        TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
  folder            TEXT NOT NULL,
  uidvalidity       TEXT NOT NULL,
  uid               INTEGER NOT NULL,
  message_id        TEXT,
  subject           TEXT,
  from_address      TEXT,
  sent_at           TEXT,
  attachment_count  INTEGER NOT NULL DEFAULT 0,
  imported_count    INTEGER NOT NULL DEFAULT 0,
  skipped_count     INTEGER NOT NULL DEFAULT 0,
  failed_count      INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL DEFAULT 'imported'
                      CHECK (status IN ('imported', 'partial', 'failed', 'skipped')),
  created_at        TEXT NOT NULL
);
CREATE UNIQUE INDEX mail_messages_uid_uq ON mail_messages (account_id, folder, uidvalidity, uid);
CREATE INDEX mail_messages_ws_idx ON mail_messages (workspace_id, created_at);

CREATE TABLE mail_attachments (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL,
  message_id    TEXT NOT NULL REFERENCES mail_messages (id) ON DELETE CASCADE,
  part_id       TEXT NOT NULL,
  filename      TEXT,
  content_type  TEXT,
  size_bytes    INTEGER,
  sha256        TEXT,
  invoice_id    TEXT,
  status        TEXT NOT NULL DEFAULT 'failed'
                  CHECK (status IN ('imported', 'duplicate', 'failed', 'skipped')),
  error         TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX mail_attachments_part_uq ON mail_attachments (message_id, part_id);

CREATE TABLE api_tokens (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  token_hash    TEXT NOT NULL,
  prefix        TEXT NOT NULL,
  scopes        TEXT NOT NULL DEFAULT 'read',
  created_by    TEXT,
  created_at    TEXT NOT NULL,
  expires_at    TEXT,
  last_used_at  TEXT,
  revoked_at    TEXT
);
CREATE UNIQUE INDEX api_tokens_hash_uq ON api_tokens (token_hash);
CREATE INDEX api_tokens_ws_idx ON api_tokens (workspace_id);
