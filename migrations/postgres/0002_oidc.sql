-- 0002_oidc (PostgreSQL): OIDC 登录事务与身份绑定确认

CREATE TABLE oidc_transactions (
  state          TEXT PRIMARY KEY,
  nonce          TEXT NOT NULL,
  code_verifier  TEXT NOT NULL,
  return_to      TEXT,
  created_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL
);

CREATE TABLE oidc_pending_bindings (
  id                TEXT PRIMARY KEY,
  issuer            TEXT NOT NULL,
  subject           TEXT NOT NULL,
  email             TEXT,
  display_name      TEXT,
  existing_user_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash        TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at        TEXT NOT NULL,
  expires_at        TEXT NOT NULL,
  resolved_at       TEXT,
  resolved_by       TEXT
);
CREATE UNIQUE INDEX oidc_pending_token_uq ON oidc_pending_bindings (token_hash);
CREATE INDEX oidc_pending_email_idx ON oidc_pending_bindings (email, status);
