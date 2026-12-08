-- 0004_reimbursement_batches (PostgreSQL): 与 SQLite 迁移结构一致
-- 一张发票最多属于一个批次；批次登记后清单锁定，单票状态仍按 invoices 维护。

CREATE TABLE reimbursement_batches (
  id                  TEXT PRIMARY KEY,
  workspace_id        TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  project_id          TEXT NOT NULL REFERENCES projects (id),
  name                TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'registered')),
  reimbursement_date  TEXT,
  registered_at       TEXT,
  registered_by       TEXT,
  created_by          TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);
CREATE INDEX reimbursement_batches_ws_idx
  ON reimbursement_batches (workspace_id, project_id, status, created_at);
CREATE INDEX reimbursement_batches_project_idx
  ON reimbursement_batches (project_id, created_at);

CREATE TABLE reimbursement_batch_invoices (
  batch_id      TEXT NOT NULL REFERENCES reimbursement_batches (id) ON DELETE CASCADE,
  invoice_id    TEXT NOT NULL REFERENCES invoices (id) ON DELETE RESTRICT,
  workspace_id  TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  amount_cents  INTEGER NOT NULL CHECK (amount_cents >= 0),
  added_by      TEXT,
  added_at      TEXT NOT NULL,
  PRIMARY KEY (batch_id, invoice_id)
);
-- 数据库层保证一张发票不会同时进入两个批次（也是并发创建的最后防线）。
CREATE UNIQUE INDEX reimbursement_batch_invoice_uq
  ON reimbursement_batch_invoices (invoice_id);
CREATE INDEX reimbursement_batch_invoices_ws_idx
  ON reimbursement_batch_invoices (workspace_id, batch_id);

CREATE TABLE reimbursement_batch_events (
  id             TEXT PRIMARY KEY,
  workspace_id   TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  batch_id       TEXT NOT NULL REFERENCES reimbursement_batches (id) ON DELETE CASCADE,
  actor_user_id  TEXT,
  actor_name     TEXT,
  action         TEXT NOT NULL,
  detail_json    TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX reimbursement_batch_events_batch_idx
  ON reimbursement_batch_events (batch_id, created_at);
