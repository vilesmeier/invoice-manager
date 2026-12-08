import { Router, type Request, type Response } from 'express';
import type { Database } from '../../db/index.ts';
import { notFound } from '../../domain/errors.ts';
import { createApiToken, listApiTokens, revokeApiToken } from '../../domain/tokens.ts';
import { requireAdmin, requireAuth } from '../auth.ts';

export function tokenRoutes(db: Database): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    res.json({ items: await listApiTokens(db, auth.workspaceId) });
  });

  router.post('/', async (req: Request, res: Response) => {
    const auth = requireAdmin(req);
    const created = await createApiToken(db, auth.workspaceId, auth.user.id, req.body ?? {});
    res.status(201).json(created);
  });

  router.delete('/:id', async (req: Request, res: Response) => {
    const auth = requireAdmin(req);
    const revoked = await revokeApiToken(db, auth.workspaceId, String(req.params.id));
    if (!revoked) throw notFound('凭据不存在或已撤销');
    res.json({ ok: true });
  });

  return router;
}
