import { Router, type Request, type Response } from 'express';
import type { AppConfig } from '../../config.ts';
import type { Database } from '../../db/index.ts';
import { createSession, deleteSession, hashToken, resolveSession } from '../../auth/session.ts';
import { verifyPassword } from '../../auth/password.ts';
import { clearCookie, serializeCookie } from '../../auth/session.ts';
import { badRequest, unauthorized } from '../../domain/errors.ts';
import { nowIso } from '../../util/time.ts';

const WINDOW_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const attempts = new Map<string, { count: number; firstAt: number }>();

function checkRateLimit(key: string): void {
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || now - entry.firstAt > WINDOW_MS) {
    attempts.set(key, { count: 1, firstAt: now });
    return;
  }
  entry.count += 1;
  if (entry.count > MAX_ATTEMPTS) {
    throw badRequest('登录尝试过于频繁，请稍后再试');
  }
}

export function authRoutes(db: Database, config: AppConfig): Router {
  const router = Router();

  router.get('/config', async (_req: Request, res: Response) => {
    res.json({
      mode: config.auth.mode,
      localLoginEnabled: config.auth.localLoginEnabled,
      oidcEnabled: config.auth.oidc.enabled,
      registrationEnabled: config.auth.oidc.autoRegister,
      oidcButtonLabel: config.auth.oidc.buttonLabel,
      workspaceName: config.seed.workspaceName,
    });
  });

  router.post('/login', async (req: Request, res: Response) => {
    if (!config.auth.localLoginEnabled) {
      throw badRequest(
        config.auth.oidc.enabled
          ? '本地密码登录已关闭，请使用统一登录'
          : '本地密码登录已关闭，请联系管理员',
      );
    }
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password) throw badRequest('请输入邮箱与密码');

    const key = `${req.ip ?? 'unknown'}:${email}`;
    checkRateLimit(key);

    const user = await db.get<{
      id: string;
      email: string;
      display_name: string;
      password_hash: string | null;
      is_active: number;
    }>('SELECT id, email, display_name, password_hash, is_active FROM users WHERE lower(email) = ?', [email]);

    const ok = user ? await verifyPassword(password, user.password_hash) : false;
    if (!user || !ok || user.is_active !== 1) {
      throw unauthorized('邮箱或密码不正确');
    }

    const membership = await db.get<{ workspace_id: string }>(
      'SELECT workspace_id FROM workspace_members WHERE user_id = ? ORDER BY created_at ASC LIMIT 1',
      [user.id],
    );
    if (!membership) throw unauthorized('该账号尚未加入任何工作空间');

    const session = await createSession(db, user.id, membership.workspace_id, config.auth.sessionDays);
    res.setHeader(
      'Set-Cookie',
      serializeCookie(config.auth.sessionCookieName, session.token, {
        maxAgeSeconds: config.auth.sessionDays * 24 * 60 * 60,
        secure: config.auth.secureCookie,
      }),
    );
    attempts.delete(key);
    res.json({ ok: true });
  });

  router.post('/logout', async (req: Request, res: Response) => {
    const cookies = req.headers.cookie ?? '';
    const match = new RegExp(`${config.auth.sessionCookieName}=([^;]+)`).exec(cookies);
    if (match?.[1]) {
      await deleteSession(db, hashToken(decodeURIComponent(match[1])));
    }
    res.setHeader('Set-Cookie', clearCookie(config.auth.sessionCookieName, config.auth.secureCookie));
    res.json({ ok: true });
  });

  router.get('/me', async (req: Request, res: Response) => {
    const cookies = req.headers.cookie ?? '';
    const match = new RegExp(`${config.auth.sessionCookieName}=([^;]+)`).exec(cookies);
    const session = match?.[1] ? await resolveSession(db, decodeURIComponent(match[1])) : null;
    if (!session) {
      res.status(401).json({ error: { code: 'unauthorized', message: '未登录' } });
      return;
    }
    res.json({
      user: {
        id: session.userId,
        name: session.displayName,
        email: session.email,
        role: session.role,
      },
      workspace: { id: session.workspaceId, name: session.workspaceName },
      serverTime: nowIso(),
    });
  });

  return router;
}
