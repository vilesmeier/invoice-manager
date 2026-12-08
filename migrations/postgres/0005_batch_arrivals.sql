-- 0005_batch_arrivals (PostgreSQL): 批次分次到账记录与逐票分配
-- 到账记录不可删除；更正/撤销通过 status/reversal_* 留痕。

CREATE TABLE reimbursement_batch_arrivals (
  id                  TEXT PRIMARY KEY,
  workspace_id        TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  batch_id            TEXT NOT NULL REFERENCES reimbursement_batches (id) ON DELETE CASCADE,
  received_date       TEXT NOT NULL,
  amount_cents        INTEGER NOT NULL CHECK (amount_cents > 0),
  transaction_ref     TEXT NOT NULL,
  note                TEXT,
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  idempotency_key     TEXT,
  created_by          TEXT,
  created_by_name     TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  reversed_by         TEXT,
  reversed_by_name    TEXT,
  reversed_at         TEXT,
  reversal_reason     TEXT,
  replaces_arrival_id TEXT REFERENCES reimbursement_batch_arrivals (id)
);
CREATE INDEX reimbursement_batch_arrivals_batch_idx
  ON reimbursement_batch_arrivals (workspace_id, batch_id, received_date, created_at);
CREATE UNIQUE INDEX reimbursement_batch_arrivals_idempotency_uq
  ON reimbursement_batch_arrivals (workspace_id, batch_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE reimbursement_batch_arrival_allocations (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  batch_id      TEXT NOT NULL REFERENCES reimbursement_batches (id) ON DELETE CASCADE,
  arrival_id    TEXT NOT NULL REFERENCES reimbursement_batch_arrivals (id) ON DELETE CASCADE,
  invoice_id    TEXT NOT NULL REFERENCES invoices (id) ON DELETE RESTRICT,
  amount_cents  INTEGER NOT NULL CHECK (amount_cents > 0),
  created_at    TEXT NOT NULL,
  UNIQUE (arrival_id, invoice_id)
);
CREATE INDEX reimbursement_batch_allocations_arrival_idx
  ON reimbursement_batch_arrival_allocations (workspace_id, batch_id, arrival_id);
CREATE INDEX reimbursement_batch_allocations_invoice_idx
  ON reimbursement_batch_arrival_allocations (workspace_id, invoice_id);
