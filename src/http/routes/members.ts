import { Router, type Request, type Response } from 'express';
import type { Database } from '../../db/index.ts';
import { isUniqueViolation } from '../../db/index.ts';
import { hashPassword } from '../../auth/password.ts';
import { deleteSessionsForUser } from '../../auth/session.ts';
import { badRequest, conflict, forbidden, notFound } from '../../domain/errors.ts';
import { requireAdmin, requireAuth } from '../auth.ts';
import { param } from '../params.ts';
import { newId, nowIso } from '../../util/time.ts';

interface MemberRow {
  id: string;
  email: string;
  display_name: string;
  is_active: number;
  role: 'admin' | 'member';
  created_at: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('邮箱必须是字符串');
  const email = value.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw badRequest('邮箱格式不正确');
  return email;
}

function normalizeDisplayName(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('姓名必须是字符串');
  const name = value.trim();
  if (!name) throw badRequest('姓名不能为空');
  if (name.length > 40) throw badRequest('姓名不能超过 40 个字符');
  return name;
}

async function countAdmins(db: Database, workspaceId: string): Promise<number> {
  const row = await db.get<{ total: number }>(
    "SELECT COUNT(*) AS total FROM workspace_members WHERE workspace_id = ? AND role = 'admin'",
    [workspaceId],
  );
  return Number(row?.total ?? 0);
}

export function memberRoutes(db: Database): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const rows = await db.all<MemberRow>(
      `SELECT u.id, u.email, u.display_name, u.is_active, m.role, m.created_at
         FROM workspace_members m
         JOIN users u ON u.id = m.user_id
        WHERE m.workspace_id = ?
        ORDER BY m.created_at ASC`,
      [auth.workspaceId],
    );
    res.json({
      items: rows.map((row) => ({
        id: row.id,
        email: row.email,
        displayName: row.display_name,
        isActive: row.is_active === 1,
        role: row.role,
        createdAt: row.created_at,
      })),
      canManage: auth.role === 'admin',
    });
  });

  router.post('/', async (req: Request, res: Response) => {
    const auth = requireAdmin(req);
    const email = normalizeEmail(req.body?.email);
    const displayName = normalizeDisplayName(req.body?.displayName);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const role = req.body?.role === 'admin' ? 'admin' : 'member';

    const existing = await db.get<{ id: string }>('SELECT id FROM users WHERE lower(email) = ?', [email]);
    if (existing) {
      // 统一身份登录创建的用户默认没有工作空间权限，管理员在此授予成员资格
      const membership = await db.get<{ ok: number }>(
        'SELECT 1 AS ok FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
        [auth.workspaceId, existing.id],
      );
      if (membership) throw conflict('该邮箱已是本空间成员');
      const now = nowIso();
      await db.transaction(async (tx) => {
        await tx.run(
          'INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
          [auth.workspaceId, existing.id, role, now],
        );
        await tx.run('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?', [
          displayName,
          now,
          existing.id,
        ]);
      });
      res.status(201).json({
        id: existing.id,
        email,
        displayName,
        role,
        isActive: true,
        createdAt: now,
        attached: true,
      });
      return;
    }

    const userId = newId();
    const now = nowIso();
    if (password.length < 8) throw badRequest('初始密码至少 8 位');
    const passwordHash = await hashPassword(password);
    try {
      await db.transaction(async (tx) => {
        await tx.run(
          `INSERT INTO users (id, email, display_name, password_hash, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)`,
          [userId, email, displayName, passwordHash, now, now],
        );
        await tx.run(
          'INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
          [auth.workspaceId, userId, role, now],
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('该邮箱已被使用');
      throw error;
    }
    res.status(201).json({ id: userId, email, displayName, role, isActive: true, createdAt: now });
  });

  router.patch('/:id', async (req: Request, res: Response) => {
    const auth = requireAdmin(req);
    const target = await db.get<MemberRow>(
      `SELECT u.id, u.email, u.display_name, u.is_active, m.role, m.created_at
         FROM workspace_members m JOIN users u ON u.id = m.user_id
        WHERE m.workspace_id = ? AND u.id = ?`,
      [auth.workspaceId, param(req, 'id')],
    );
    if (!target) throw notFound('成员不存在');

    const isSelf = target.id === auth.user.id;
    const patch: { displayName?: string; role?: 'admin' | 'member'; isActive?: boolean; password?: string } = {};

    if (req.body?.displayName !== undefined) patch.displayName = normalizeDisplayName(req.body.displayName);
    if (req.body?.role !== undefined) {
      if (req.body.role !== 'admin' && req.body.role !== 'member') throw badRequest('角色不合法');
      patch.role = req.body.role;
    }
    if (req.body?.isActive !== undefined) patch.isActive = Boolean(req.body.isActive);
    if (req.body?.password !== undefined) {
      if (typeof req.body.password !== 'string' || req.body.password.length < 8) {
        throw badRequest('密码至少 8 位');
      }
      patch.password = req.body.password;
    }

    if (isSelf && ((patch.role && patch.role !== 'admin') || patch.isActive === false)) {
      throw forbidden('不能降低或停用自己的管理员账号');
    }
    if (target.role === 'admin' && (patch.role === 'member' || patch.isActive === false)) {
      const admins = await countAdmins(db, auth.workspaceId);
      if (admins <= 1) throw conflict('至少保留一名管理员');
    }

    await db.transaction(async (tx) => {
      if (patch.displayName) {
        await tx.run('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?', [
          patch.displayName,
          nowIso(),
          target.id,
        ]);
      }
      if (patch.isActive !== undefined) {
        await tx.run('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?', [
          patch.isActive ? 1 : 0,
          nowIso(),
          target.id,
        ]);
      }
      if (patch.password) {
        await tx.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [
          await hashPassword(patch.password),
          nowIso(),
          target.id,
        ]);
      }
      if (patch.role) {
        await tx.run('UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?', [
          patch.role,
          auth.workspaceId,
          target.id,
        ]);
      }
    });

    if (patch.password || patch.isActive === false) {
      await deleteSessionsForUser(db, target.id);
    }
    res.json({ ok: true });
  });

  router.delete('/:id', async (req: Request, res: Response) => {
    const auth = requireAdmin(req);
    if (param(req, 'id') === auth.user.id) throw forbidden('不能移除自己');
    const target = await db.get<MemberRow>(
      `SELECT u.id, u.email, u.display_name, u.is_active, m.role, m.created_at
         FROM workspace_members m JOIN users u ON u.id = m.user_id
        WHERE m.workspace_id = ? AND u.id = ?`,
      [auth.workspaceId, param(req, 'id')],
    );
    if (!target) throw notFound('成员不存在');
    if (target.role === 'admin') {
      const admins = await countAdmins(db, auth.workspaceId);
      if (admins <= 1) throw conflict('至少保留一名管理员');
    }
    const remaining = await db.get<{ total: number }>(
      'SELECT COUNT(*) AS total FROM workspace_members WHERE user_id = ? AND workspace_id <> ?',
      [target.id, auth.workspaceId],
    );
    await db.transaction(async (tx) => {
      await tx.run('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [
        auth.workspaceId,
        target.id,
      ]);
      if (Number(remaining?.total ?? 0) === 0) {
        await tx.run('DELETE FROM users WHERE id = ?', [target.id]);
      }
    });
    await deleteSessionsForUser(db, target.id);
    res.json({ ok: true });
  });

  return router;
}
