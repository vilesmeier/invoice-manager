import { createHash, randomBytes } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import * as client from 'openid-client';
import type { AppConfig } from '../../config.ts';
import type { Database } from '../../db/index.ts';
import { verifyPassword } from '../../auth/password.ts';
import {
  approvePendingBinding,
  bindIdentity,
  createOidcTransaction,
  createOidcUser,
  createPendingBinding,
  findPendingBinding,
  findUserByEmail,
  findUserByIdentity,
  firstWorkspace,
  getOidcConfiguration,
  membershipFor,
  purgeExpiredOidcTransactions,
} from '../../auth/oidc.ts';
import { consumeOidcTransaction } from '../../auth/oidc.ts';
import {
  createSession,
  createUserWithMembership,
  hashToken,
  serializeCookie,
} from '../../auth/session.ts';
import { badRequest, notFound, unauthorized } from '../../domain/errors.ts';
import { nowIso } from '../../util/time.ts';
import { logger } from '../../util/logger.ts';

function fail(res: Response, code: string): void {
  res.redirect(`/?login_error=${encodeURIComponent(code)}`);
}

async function issueSession(
  db: Database,
  config: AppConfig,
  res: Response,
  userId: string,
  workspaceId: string,
  returnTo: string | null,
): Promise<void> {
  const session = await createSession(db, userId, workspaceId, config.auth.sessionDays);
  res.setHeader(
    'Set-Cookie',
    serializeCookie(config.auth.sessionCookieName, session.token, {
      maxAgeSeconds: config.auth.sessionDays * 24 * 60 * 60,
      secure: config.auth.secureCookie,
    }),
  );
  res.redirect(returnTo && returnTo.startsWith('/') ? returnTo : '/');
}

export function oidcRoutes(db: Database, config: AppConfig): Router {
  const router = Router();

  router.get('/start', async (req: Request, res: Response) => {
    if (!config.auth.oidc.enabled) throw notFound('未启用 OIDC 登录');
    const oidc = await getOidcConfiguration(config);
    await purgeExpiredOidcTransactions(db);

    const state = client.randomState();
    const nonce = client.randomNonce();
    const codeVerifier = client.randomPKCECodeVerifier();
    const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
    const returnTo = typeof req.query.returnTo === 'string' ? req.query.returnTo : null;

    await createOidcTransaction(db, { state, nonce, codeVerifier, returnTo });
    const url = client.buildAuthorizationUrl(oidc, {
      redirect_uri: config.auth.oidc.redirectUri,
      scope: config.auth.oidc.scopes,
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    res.redirect(url.href);
  });

  router.get('/callback', async (req: Request, res: Response) => {
    if (!config.auth.oidc.enabled) throw notFound('未启用 OIDC 登录');
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    if (!state) return fail(res, 'missing_state');

    const transaction = await consumeOidcTransaction(db, state);
    if (!transaction) return fail(res, 'invalid_state');

    const oidc = await getOidcConfiguration(config);
    let tokens: Awaited<ReturnType<typeof client.authorizationCodeGrant>>;
    try {
      const currentUrl = new URL(`${config.appBaseUrl}${req.originalUrl}`);
      tokens = await client.authorizationCodeGrant(oidc, currentUrl, {
        pkceCodeVerifier: transaction.codeVerifier,
        expectedState: state,
        expectedNonce: transaction.nonce,
        idTokenExpected: true,
      });
    } catch (error) {
      logger.warn('oidc callback failed', {
        message: error instanceof Error ? error.message : String(error),
      });
      return fail(res, 'callback_failed');
    }

    const tokenClaims = tokens.claims();
    if (!tokenClaims) return fail(res, 'missing_claims');
    let claims: Record<string, unknown> = tokenClaims as unknown as Record<string, unknown>;
    if (!claims.email && tokens.access_token) {
      // 部分 IdP 只把 email 放在 UserInfo，ID Token 里没有
      try {
        const userinfo = await client.fetchUserInfo(oidc, tokens.access_token, String(claims.sub));
        claims = { ...claims, ...(userinfo as unknown as Record<string, unknown>) };
      } catch (error) {
        logger.warn('oidc userinfo failed', {
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const issuer = typeof claims.iss === 'string' ? claims.iss : '';
    const subject = typeof claims.sub === 'string' ? claims.sub : '';
    if (!issuer || !subject) return fail(res, 'missing_claims');
    if (issuer.replace(/\/$/, '') !== config.auth.oidc.issuer.replace(/\/$/, '')) {
      return fail(res, 'issuer_mismatch');
    }

    const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : null;
    const displayName =
      (typeof claims.name === 'string' && claims.name) ||
      (typeof claims.preferred_username === 'string' && claims.preferred_username) ||
      email ||
      subject;
    const known = await findUserByIdentity(db, issuer, subject);
    if (known) {
      if (known.isActive !== 1) return fail(res, 'account_disabled');
      const workspace = await firstWorkspace(db, config.seed.workspaceName);
      const membership = await membershipFor(db, workspace.id, known.id);
      if (!membership) return fail(res, 'no_workspace_access');
      return issueSession(db, config, res, known.id, membership.workspaceId, transaction.returnTo);
    }

    if (!email) return fail(res, 'missing_email');

    const sameEmail = await findUserByEmail(db, email);
    if (sameEmail) {
      // 已有本地账号：必须由本人用本地密码显式确认，绝不按邮箱自动合并
      if (!sameEmail.passwordHash || sameEmail.oidcIssuer) {
        logger.warn('oidc identity conflict', { email, issuer, subject });
        return fail(res, 'identity_conflict');
      }
      const token = randomBytes(24).toString('hex');
      await createPendingBinding(db, {
        issuer,
        subject,
        email,
        displayName,
        existingUserId: sameEmail.id,
        token,
        tokenHash: hashToken(token),
      });
      return res.redirect(`/?bind=${token}`);
    }

    const users = await db.get<{ total: number }>('SELECT COUNT(*) AS total FROM users');
    if (Number(users?.total ?? 0) === 0 && config.auth.oidc.bootstrapAdmin) {
      const workspace = await firstWorkspace(db, config.seed.workspaceName);
      const userId = await createUserWithMembership(db, {
        email,
        displayName,
        passwordHash: null,
        role: 'admin',
        workspaceId: workspace.id,
        oidcIssuer: issuer,
        oidcSubject: subject,
      });
      logger.info('oidc bootstrap admin created', { email });
      return issueSession(db, config, res, userId, workspace.id, transaction.returnTo);
    }

    if (!config.auth.oidc.autoRegister) {
      logger.warn('oidc registration disabled', { email, issuer, subject });
      return fail(res, 'registration_disabled');
    }

    await createOidcUser(db, { email, displayName, issuer, subject });
    // 登录成功不等于获得工作空间权限：不带会话，等待管理员添加
    return res.redirect('/?login_pending=1');
  });

  router.post('/bind', async (req: Request, res: Response) => {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!token) throw badRequest('缺少绑定令牌');
    if (!password) throw badRequest('请输入本地账号密码以确认绑定');

    const pending = await findPendingBinding(db, hashToken(token));
    if (!pending) throw badRequest('绑定链接已失效，请重新登录');

    const user = await db.get<{
      id: string;
      email: string;
      password_hash: string | null;
      oidc_issuer: string | null;
      is_active: number;
    }>('SELECT id, email, password_hash, oidc_issuer, is_active FROM users WHERE id = ?', [
      pending.existingUserId,
    ]);
    if (!user) throw badRequest('待绑定账号不存在');
    if (user.is_active !== 1) throw unauthorized('账号已被停用');
    if (user.oidc_issuer) throw badRequest('该账号已绑定其他统一身份');

    const ok = await verifyPassword(password, user.password_hash);
    if (!ok) throw unauthorized('本地账号密码不正确');

    const approved = await approvePendingBinding(db, pending.id);
    if (!approved) throw badRequest('绑定请求已被处理');

    await bindIdentity(db, user.id, pending.issuer, pending.subject);

    const workspace = await firstWorkspace(db, config.seed.workspaceName);
    const membership = await membershipFor(db, workspace.id, user.id);
    if (!membership) {
      res.json({ ok: true, pendingAccess: true });
      return;
    }
    const session = await createSession(db, user.id, membership.workspaceId, config.auth.sessionDays);
    res.setHeader(
      'Set-Cookie',
      serializeCookie(config.auth.sessionCookieName, session.token, {
        maxAgeSeconds: config.auth.sessionDays * 24 * 60 * 60,
        secure: config.auth.secureCookie,
      }),
    );
    res.json({ ok: true, redirect: '/' });
  });

  router.get('/health', async (_req: Request, res: Response) => {
    if (!config.auth.oidc.enabled) {
      res.json({ enabled: false });
      return;
    }
    try {
      const oidc = await getOidcConfiguration(config);
      res.json({
        enabled: true,
        issuer: config.auth.oidc.issuer,
        authorizationEndpoint: oidc.serverMetadata().authorization_endpoint,
        supportsPKCE: oidc.serverMetadata().supportsPKCE(),
      });
    } catch (error) {
      res.status(503).json({
        enabled: true,
        error: error instanceof Error ? error.message : String(error),
        time: nowIso(),
      });
    }
  });

  return router;
}
