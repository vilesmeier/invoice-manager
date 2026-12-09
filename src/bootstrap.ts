import type { AppConfig } from './config.ts';
import type { Database } from './db/index.ts';
import { hashPassword } from './auth/password.ts';
import { createUserWithMembership } from './auth/session.ts';
import { newId, nowIso } from './util/time.ts';
import { logger } from './util/logger.ts';

export interface BootstrapResult {
  workspaceId: string;
  adminEmail: string;
  adminCreated: boolean;
  warnings: string[];
}

/**
 * 首次启动时创建默认工作空间与管理员账号。
 * 已存在管理员时不会覆盖密码，避免重启后把用户改过的密码重置回环境变量值。
 */
export async function bootstrap(db: Database, config: AppConfig): Promise<BootstrapResult> {
  const warnings: string[] = [];

  let workspace = await db.get<{ id: string; name: string }>(
    'SELECT id, name FROM workspaces ORDER BY created_at ASC LIMIT 1',
  );
  if (!workspace) {
    const workspaceId = newId();
    await db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
      workspaceId,
      config.seed.workspaceName,
      nowIso(),
    ]);
    workspace = { id: workspaceId, name: config.seed.workspaceName };
    logger.info('workspace created', { workspaceId, name: workspace.name });
  }

  const existingAdmin = await db.get<{ id: string }>('SELECT id FROM users WHERE lower(email) = ?', [
    config.seed.adminEmail,
  ]);

  let adminCreated = false;
  // 密码登录关闭时不再创建无法登录的本地管理员；由 OIDC bootstrap 或预置账号负责。
  const localAdminWanted = config.auth.localLoginEnabled;
  if (!existingAdmin && localAdminWanted) {
    if (config.seed.adminPassword.length < 8) {
      throw new Error('ADMIN_PASSWORD 至少 8 位，请在 .env 中重新配置');
    }
    const passwordHash = await hashPassword(config.seed.adminPassword);
    await createUserWithMembership(db, {
      email: config.seed.adminEmail,
      displayName: config.seed.adminName,
      passwordHash,
      role: 'admin',
      workspaceId: workspace.id,
    });
    adminCreated = true;
    logger.info('admin user created', { email: config.seed.adminEmail });
    if (config.seed.adminPassword === 'change-me-now') {
      warnings.push('当前使用默认管理员密码，请立刻在 .env 中修改 ADMIN_PASSWORD 并重建管理员，或改用 OIDC 登录。');
    }
  } else if (!existingAdmin && config.auth.oidc.enabled) {
    warnings.push(
      config.auth.oidc.bootstrapAdmin
        ? 'OIDC 模式且尚无用户：首个成功登录的统一身份用户将自动成为管理员。'
        : 'OIDC 模式且尚无用户，且 OIDC_BOOTSTRAP_ADMIN=false：请先通过脚本创建管理员，否则无人可登录。',
    );
  } else if (existingAdmin) {
    const membership = await db.get<{ role: string }>(
      'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
      [workspace.id, existingAdmin.id],
    );
    if (!membership) {
      await db.run(
        "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)",
        [workspace.id, existingAdmin.id, nowIso()],
      );
      warnings.push('管理员账号已存在但不在默认工作空间，已自动加入。');
    }
  }

  return {
    workspaceId: workspace.id,
    adminEmail: config.seed.adminEmail,
    adminCreated,
    warnings,
  };
}
