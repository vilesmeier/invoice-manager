import type { Request, RequestHandler } from 'express';
import type { AppConfig } from '../config.ts';
import type { Database } from '../db/index.ts';
import { forbidden, unauthorized } from '../domain/errors.ts';
import { parseCookies, resolveSession, touchSession, type SessionUser } from '../auth/session.ts';

export interface RequestAuth {
  user: { id: string; name: string; email: string };
  role: 'admin' | 'member';
  workspaceId: string;
  workspaceName: string;
  tokenHash: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: RequestAuth;
    }
  }
}

function toRequestAuth(session: SessionUser): RequestAuth {
  return {
    user: { id: session.userId, name: session.displayName, email: session.email },
    role: session.role,
    workspaceId: session.workspaceId,
    workspaceName: session.workspaceName,
    tokenHash: session.sessionTokenHash,
  };
}

export function attachAuth(db: Database, config: AppConfig): RequestHandler {
  return (req, _res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[config.auth.sessionCookieName] ?? null;
    void resolveSession(db, token)
      .then(async (session) => {
        if (session) {
          req.auth = toRequestAuth(session);
          await touchSession(db, session.sessionTokenHash).catch(() => undefined);
        }
        next();
      })
      .catch(next);
  };
}

export function requireAuth(req: Request): RequestAuth {
  if (!req.auth) throw unauthorized();
  return req.auth;
}

export function requireAdmin(req: Request): RequestAuth {
  const auth = requireAuth(req);
  if (auth.role !== 'admin') throw forbidden('仅工作空间管理员可以执行该操作');
  return auth;
}
