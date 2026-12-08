import { createHash, randomBytes } from 'node:crypto';
import type { Database } from '../db/index.ts';
import { newId, nowIso } from '../util/time.ts';

export interface SessionUser {
  userId: string;
  email: string;
  displayName: string;
  role: 'admin' | 'member';
  workspaceId: string;
  workspaceName: string;
  sessionTokenHash: string;
}

export interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string | null;
  is_active: number;
  oidc_issuer: string | null;
  oidc_subject: string | null;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function createSession(
  db: Database,
  userId: string,
  workspaceId: string,
  days: number,
): Promise<{ token: string; expiresAt: string }> {
  const token = randomBytes(32).toString('hex');
  const now = new Date();
  const expires = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  await db.run(
    `INSERT INTO sessions (token_hash, user_id, workspace_id, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [hashToken(token), userId, workspaceId, now.toISOString(), now.toISOString(), expires.toISOString()],
  );
  return { token, expiresAt: expires.toISOString() };
}

export async function resolveSession(db: Database, token: string | null): Promise<SessionUser | null> {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const row = await db.get<{
    user_id: string;
    workspace_id: string;
    expires_at: string;
    email: string;
    display_name: string;
    is_active: number;
    role: 'admin' | 'member';
    workspace_name: string;
  }>(
    `SELECT s.user_id, s.workspace_id, s.expires_at,
            u.email, u.display_name, u.is_active,
            m.role, w.name AS workspace_name
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN workspace_members m ON m.user_id = s.user_id AND m.workspace_id = s.workspace_id
       JOIN workspaces w ON w.id = s.workspace_id
      WHERE s.token_hash = ?`,
    [tokenHash],
  );
  if (!row) return null;
  if (row.is_active !== 1) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await db.run('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
    return null;
  }
  return {
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    sessionTokenHash: tokenHash,
  };
}

export async function touchSession(db: Database, tokenHash: string): Promise<void> {
  await db.run('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', [nowIso(), tokenHash]);
}

export async function deleteSession(db: Database, tokenHash: string): Promise<void> {
  await db.run('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
}

export async function deleteSessionsForUser(db: Database, userId: string): Promise<void> {
  await db.run('DELETE FROM sessions WHERE user_id = ?', [userId]);
}

export async function purgeExpiredSessions(db: Database): Promise<void> {
  await db.run('DELETE FROM sessions WHERE expires_at <= ?', [nowIso()]);
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    const value = part.slice(index + 1).trim();
    result[key] = decodeURIComponent(value);
  }
  return result;
}

export function serializeCookie(
  name: string,
  value: string,
  options: { maxAgeSeconds?: number; secure?: boolean } = {},
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (options.maxAgeSeconds !== undefined) parts.push(`Max-Age=${options.maxAgeSeconds}`);
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookie(name: string, secure: boolean): string {
  return serializeCookie(name, '', { maxAgeSeconds: 0, secure });
}

export async function createUserWithMembership(
  db: Database,
  input: {
    email: string;
    displayName: string;
    passwordHash: string | null;
    role: 'admin' | 'member';
    workspaceId: string;
    oidcIssuer?: string | null;
    oidcSubject?: string | null;
  },
): Promise<string> {
  const id = newId();
  const now = nowIso();
  await db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO users (id, email, display_name, password_hash, oidc_issuer, oidc_subject, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [
        id,
        input.email.toLowerCase(),
        input.displayName,
        input.passwordHash,
        input.oidcIssuer ?? null,
        input.oidcSubject ?? null,
        now,
        now,
      ],
    );
    await tx.run(
      'INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      [input.workspaceId, id, input.role, now],
    );
  });
  return id;
}
