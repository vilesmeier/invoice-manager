import { createHash, randomBytes } from 'node:crypto';
import type { Database } from '../db/index.ts';
import { badRequest } from './errors.ts';
import { newId, nowIso } from '../util/time.ts';

export interface ApiTokenRow {
  id: string;
  workspace_id: string;
  name: string;
  token_hash: string;
  prefix: string;
  scopes: string;
  created_by: string | null;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
}

export const READ_SCOPE = 'read';

export function hashApiToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface CreatedToken {
  id: string;
  name: string;
  prefix: string;
  token: string;
  expiresAt: string | null;
}

/** 创建只读 Token；明文只返回一次。 */
export async function createApiToken(
  db: Database,
  workspaceId: string,
  userId: string,
  input: { name?: unknown; expiresInDays?: unknown },
): Promise<CreatedToken> {
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 80) : 'MCP 客户端';
  const days = input.expiresInDays === undefined || input.expiresInDays === null
    ? 90
    : Number(input.expiresInDays);
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    throw badRequest('有效期需在 1–3650 天之间');
  }
  const token = `inv_${randomBytes(24).toString('base64url')}`;
  const id = newId();
  const now = nowIso();
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
  await db.run(
    `INSERT INTO api_tokens (id, workspace_id, name, token_hash, prefix, scopes, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, workspaceId, name, hashApiToken(token), token.slice(0, 10), READ_SCOPE, userId, now, expiresAt],
  );
  return { id, name, prefix: token.slice(0, 10), token, expiresAt };
}

export async function listApiTokens(db: Database, workspaceId: string): Promise<Array<{
  id: string;
  name: string;
  prefix: string;
  scopes: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}>> {
  const rows = await db.all<ApiTokenRow>(
    'SELECT * FROM api_tokens WHERE workspace_id = ? ORDER BY created_at DESC',
    [workspaceId],
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: row.scopes,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  }));
}

export async function revokeApiToken(db: Database, workspaceId: string, id: string): Promise<boolean> {
  const result = await db.run(
    'UPDATE api_tokens SET revoked_at = ? WHERE workspace_id = ? AND id = ? AND revoked_at IS NULL',
    [nowIso(), workspaceId, id],
  );
  return result.changes > 0;
}

export interface ResolvedToken {
  tokenId: string;
  workspaceId: string;
  scopes: string[];
}

/** 解析 Bearer Token：校验存在、未撤销、未过期，并刷新 last_used_at。 */
export async function resolveApiToken(db: Database, raw: string | null): Promise<ResolvedToken | null> {
  if (!raw) return null;
  const token = raw.startsWith('Bearer ') ? raw.slice(7).trim() : raw.trim();
  if (!token) return null;
  const row = await db.get<ApiTokenRow>('SELECT * FROM api_tokens WHERE token_hash = ?', [hashApiToken(token)]);
  if (!row) return null;
  if (row.revoked_at) return null;
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) return null;
  await db.run('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', [nowIso(), row.id]);
  return {
    tokenId: row.id,
    workspaceId: row.workspace_id,
    scopes: row.scopes.split(',').map((scope) => scope.trim()).filter(Boolean),
  };
}
