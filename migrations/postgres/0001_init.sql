-- 0001_init (PostgreSQL): 与 migrations/sqlite/0001_init.sql 结构一致
-- 金额一律整数分（INTEGER），票号/税号为 TEXT 以保留前导零。

CREATE TABLE workspaces (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE TABLE users (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL,
  display_name   TEXT NOT NULL,
  password_hash  TEXT,
  oidc_issuer    TEXT,
  oidc_subject   TEXT,
  is_active      INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));
CREATE UNIQUE INDEX users_oidc_uq ON users (oidc_issuer, oidc_subject)
  WHERE oidc_issuer IS NOT NULL AND oidc_subject IS NOT NULL;

CREATE TABLE workspace_members (
  workspace_id  TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  created_at    TEXT NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);

CREATE TABLE sessions (
  token_hash    TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  workspace_id  TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  created_at    TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  expires_at    TEXT NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE projects (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  code          TEXT,
  note          TEXT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  archived_at   TEXT
);
CREATE UNIQUE INDEX projects_active_name_uq ON projects (workspace_id, name) WHERE status = 'active';
CREATE INDEX projects_workspace_idx ON projects (workspace_id, status);

CREATE TABLE invoice_files (
  id             TEXT PRIMARY KEY,
  workspace_id   TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  invoice_id     TEXT,
  original_name  TEXT NOT NULL,
  storage_path   TEXT NOT NULL,
  sha256         TEXT NOT NULL,
  size_bytes     INTEGER NOT NULL,
  page_count     INTEGER,
  mime_type      TEXT NOT NULL,
  uploaded_by    TEXT,
  created_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX invoice_files_sha_uq ON invoice_files (workspace_id, sha256);

CREATE TABLE invoices (
  id                       TEXT PRIMARY KEY,
  workspace_id             TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  project_id               TEXT REFERENCES projects (id) ON DELETE SET NULL,
  file_id                  TEXT REFERENCES invoice_files (id),
  invoice_type             TEXT,
  invoice_code             TEXT,
  invoice_number           TEXT,
  issue_date               TEXT,
  buyer_name               TEXT,
  buyer_tax_id             TEXT,
  seller_name              TEXT,
  seller_tax_id            TEXT,
  amount_excl_tax_cents    INTEGER,
  tax_cents                INTEGER,
  total_cents              INTEGER,
  remark                   TEXT,
  issuer_name              TEXT,
  extension_json           TEXT,
  recognition_status       TEXT NOT NULL DEFAULT 'pending'
                             CHECK (recognition_status IN ('pending', 'recognizing', 'needs_review', 'confirmed', 'failed')),
  recognition_source       TEXT,
  recognition_error_code   TEXT,
  recognition_error        TEXT,
  field_sources_json       TEXT,
  field_conflicts_json     TEXT,
  manual_fields_json       TEXT,
  dedup_key                TEXT,
  reimbursement_status     TEXT NOT NULL DEFAULT 'unreimbursed'
                             CHECK (reimbursement_status IN ('unreimbursed', 'reimbursed', 'received')),
  reimbursed_amount_cents  INTEGER,
  reimbursement_date       TEXT,
  arrival_date             TEXT,
  arrived_amount_cents     INTEGER,
  confirmed_at             TEXT,
  confirmed_by             TEXT,
  created_by               TEXT,
  created_at               TEXT NOT NULL,
  updated_at               TEXT NOT NULL
);
CREATE UNIQUE INDEX invoices_dedup_uq ON invoices (workspace_id, dedup_key)
  WHERE dedup_key IS NOT NULL;
CREATE INDEX invoices_workspace_status_idx ON invoices (workspace_id, recognition_status);
CREATE INDEX invoices_workspace_project_idx ON invoices (workspace_id, project_id);
CREATE INDEX invoices_workspace_reim_idx ON invoices (workspace_id, reimbursement_status);

CREATE TABLE invoice_items (
  id                TEXT PRIMARY KEY,
  invoice_id        TEXT NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  workspace_id      TEXT NOT NULL,
  line_no           INTEGER NOT NULL,
  name              TEXT,
  spec              TEXT,
  unit              TEXT,
  quantity_text     TEXT,
  unit_price_text   TEXT,
  tax_rate_text     TEXT,
  amount_cents      INTEGER,
  created_at        TEXT NOT NULL
);
CREATE INDEX invoice_items_invoice_idx ON invoice_items (invoice_id);

CREATE TABLE invoice_events (
  id             TEXT PRIMARY KEY,
  workspace_id   TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  invoice_id     TEXT NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  actor_user_id  TEXT,
  actor_name     TEXT,
  action         TEXT NOT NULL,
  detail_json    TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX invoice_events_invoice_idx ON invoice_events (invoice_id, created_at);

CREATE TABLE recognition_runs (
  id             TEXT PRIMARY KEY,
  workspace_id   TEXT NOT NULL,
  invoice_id     TEXT NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  trigger        TEXT NOT NULL,
  source         TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
  text_chars     INTEGER,
  page_count     INTEGER,
  error_code     TEXT,
  error_message  TEXT,
  started_at     TEXT NOT NULL,
  finished_at    TEXT NOT NULL
);
CREATE INDEX recognition_runs_invoice_idx ON recognition_runs (invoice_id, started_at);

CREATE TABLE app_settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
