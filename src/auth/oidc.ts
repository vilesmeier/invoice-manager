import * as client from 'openid-client';
import type { AppConfig } from '../config.ts';
import type { Database } from '../db/index.ts';
import { newId, nowIso } from '../util/time.ts';

let configurationPromise: Promise<client.Configuration> | null = null;

/** 仅用于测试：切换 issuer 或重置状态时清空 discovery 缓存。 */
export function resetOidcConfiguration(): void {
  configurationPromise = null;
}

export async function getOidcConfiguration(config: AppConfig): Promise<client.Configuration> {
  if (!configurationPromise) {
    configurationPromise = (async () => {
      const issuer = new URL(config.auth.oidc.issuer);
      const clientAuth = config.auth.oidc.clientSecret
        ? client.ClientSecretBasic(config.auth.oidc.clientSecret)
        : undefined;
      // 本地 HTTP 测试提供商需要显式放行；HTTPS 提供商不降级
      const options = issuer.protocol === 'http:' ? { execute: [client.allowInsecureRequests] } : undefined;
      return client.discovery(issuer, config.auth.oidc.clientId, undefined, clientAuth, options);
    })().catch((error: unknown) => {
      configurationPromise = null;
      throw error;
    });
  }
  return configurationPromise;
}

export interface OidcTransaction {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string | null;
}

export async function createOidcTransaction(
  db: Database,
  transaction: OidcTransaction,
  ttlMs = 10 * 60 * 1000,
): Promise<void> {
  const now = new Date();
  await db.run(
    `INSERT INTO oidc_transactions (state, nonce, code_verifier, return_to, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      transaction.state,
      transaction.nonce,
      transaction.codeVerifier,
      transaction.returnTo,
      now.toISOString(),
      new Date(now.getTime() + ttlMs).toISOString(),
    ],
  );
}

/** 一次性消费 state：并发回调只有第一个能拿到事务。 */
export async function consumeOidcTransaction(
  db: Database,
  state: string,
): Promise<{ nonce: string; codeVerifier: string; returnTo: string | null } | null> {
  const row = await db.get<{
    nonce: string;
    code_verifier: string;
    return_to: string | null;
    expires_at: string;
  }>('SELECT nonce, code_verifier, return_to, expires_at FROM oidc_transactions WHERE state = ?', [state]);
  if (!row) return null;
  const deleted = await db.run('DELETE FROM oidc_transactions WHERE state = ?', [state]);
  if (deleted.changes === 0) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return { nonce: row.nonce, codeVerifier: row.code_verifier, returnTo: row.return_to };
}

export async function purgeExpiredOidcTransactions(db: Database): Promise<void> {
  await db.run('DELETE FROM oidc_transactions WHERE expires_at <= ?', [nowIso()]);
}

export interface PendingBinding {
  id: string;
  issuer: string;
  subject: string;
  email: string | null;
  displayName: string | null;
  existingUserId: string;
  token: string;
}

export async function createPendingBinding(
  db: Database,
  input: Omit<PendingBinding, 'id'> & { tokenHash: string },
  ttlMs = 15 * 60 * 1000,
): Promise<string> {
  const id = newId();
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.run(
      `DELETE FROM oidc_pending_bindings
        WHERE issuer = ? AND subject = ? AND status = 'pending'`,
      [input.issuer, input.subject],
    );
    await tx.run(
      `INSERT INTO oidc_pending_bindings
         (id, issuer, subject, email, display_name, existing_user_id, token_hash, status, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      [
        id,
        input.issuer,
        input.subject,
        input.email,
        input.displayName,
        input.existingUserId,
        input.tokenHash,
        now.toISOString(),
        new Date(now.getTime() + ttlMs).toISOString(),
      ],
    );
  });
  return id;
}

export async function findPendingBinding(
  db: Database,
  tokenHash: string,
): Promise<{ id: string; issuer: string; subject: string; existingUserId: string; expiresAt: string } | null> {
  const row = await db.get<{
    id: string;
    issuer: string;
    subject: string;
    existing_user_id: string;
    expires_at: string;
  }>(
    `SELECT id, issuer, subject, existing_user_id, expires_at
       FROM oidc_pending_bindings
      WHERE token_hash = ? AND status = 'pending'`,
    [tokenHash],
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return {
    id: row.id,
    issuer: row.issuer,
    subject: row.subject,
    existingUserId: row.existing_user_id,
    expiresAt: row.expires_at,
  };
}

export async function approvePendingBinding(db: Database, id: string): Promise<boolean> {
  const updated = await db.run(
    "UPDATE oidc_pending_bindings SET status = 'approved', resolved_at = ? WHERE id = ? AND status = 'pending'",
    [nowIso(), id],
  );
  return updated.changes > 0;
}

export async function findUserByIdentity(
  db: Database,
  issuer: string,
  subject: string,
): Promise<{ id: string; email: string; displayName: string; isActive: number } | null> {
  const row = await db.get<{
    id: string;
    email: string;
    display_name: string;
    is_active: number;
  }>('SELECT id, email, display_name, is_active FROM users WHERE oidc_issuer = ? AND oidc_subject = ?', [
    issuer,
    subject,
  ]);
  return row
    ? { id: row.id, email: row.email, displayName: row.display_name, isActive: row.is_active }
    : null;
}

export async function findUserByEmail(
  db: Database,
  email: string,
): Promise<{
  id: string;
  email: string;
  displayName: string;
  passwordHash: string | null;
  oidcIssuer: string | null;
  oidcSubject: string | null;
  isActive: number;
} | null> {
  const row = await db.get<{
    id: string;
    email: string;
    display_name: string;
    password_hash: string | null;
    oidc_issuer: string | null;
    oidc_subject: string | null;
    is_active: number;
  }>(
    'SELECT id, email, display_name, password_hash, oidc_issuer, oidc_subject, is_active FROM users WHERE lower(email) = ?',
    [email.toLowerCase()],
  );
  return row
    ? {
        id: row.id,
        email: row.email,
        displayName: row.display_name,
        passwordHash: row.password_hash,
        oidcIssuer: row.oidc_issuer,
        oidcSubject: row.oidc_subject,
        isActive: row.is_active,
      }
    : null;
}

export async function bindIdentity(
  db: Database,
  userId: string,
  issuer: string,
  subject: string,
): Promise<void> {
  await db.run(
    'UPDATE users SET oidc_issuer = ?, oidc_subject = ?, updated_at = ? WHERE id = ?',
    [issuer, subject, nowIso(), userId],
  );
}

/** 创建没有工作空间成员资格的用户（登录成功不等于授权）。 */
export async function createOidcUser(
  db: Database,
  input: { email: string; displayName: string; issuer: string; subject: string },
): Promise<string> {
  const id = newId();
  const now = nowIso();
  await db.run(
    `INSERT INTO users (id, email, display_name, password_hash, oidc_issuer, oidc_subject, is_active, created_at, updated_at)
     VALUES (?, ?, ?, NULL, ?, ?, 1, ?, ?)`,
    [id, input.email.toLowerCase(), input.displayName, input.issuer, input.subject, now, now],
  );
  return id;
}

export async function firstWorkspace(
  db: Database,
  fallbackName: string,
): Promise<{ id: string; name: string }> {
  const existing = await db.get<{ id: string; name: string }>(
    'SELECT id, name FROM workspaces ORDER BY created_at ASC LIMIT 1',
  );
  if (existing) return existing;
  const id = newId();
  await db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
    id,
    fallbackName,
    nowIso(),
  ]);
  return { id, name: fallbackName };
}

export async function membershipFor(
  db: Database,
  workspaceId: string,
  userId: string,
): Promise<{ workspaceId: string; workspaceName: string; role: 'admin' | 'member' } | null> {
  const row = await db.get<{ workspace_id: string; workspace_name: string; role: 'admin' | 'member' }>(
    `SELECT m.workspace_id, w.name AS workspace_name, m.role
       FROM workspace_members m
       JOIN workspaces w ON w.id = m.workspace_id
      WHERE m.workspace_id = ? AND m.user_id = ?`,
    [workspaceId, userId],
  );
  return row
    ? { workspaceId: row.workspace_id, workspaceName: row.workspace_name, role: row.role }
    : null;
}

export type { client };
