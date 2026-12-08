import { Router, type Request, type Response } from 'express';
import type { AppConfig } from '../../config.ts';
import type { Database } from '../../db/index.ts';
import { badRequest, notFound } from '../../domain/errors.ts';
import type { RecognitionQueue } from '../../pdf/recognize.ts';
import {
  getMailAccount,
  listMailMessages,
  retryMailAttachment,
  runMailSync,
  saveMailAccount,
  setMailAccountEnabled,
  testConnection,
  toAccountDto,
  updateMailSchedule,
} from '../../mail/service.ts';
import { requireAdmin } from '../auth.ts';

export function mailRoutes(db: Database, config: AppConfig, queue: RecognitionQueue): Router {
  const router = Router();

  router.get('/account', async (req: Request, res: Response) => {
    const auth = requireAdmin(req);
    const account = await getMailAccount(db, auth.workspaceId);
    const state = account
      ? await db.get<{ uidvalidity: string; last_uid: number; updated_at: string }>(
          'SELECT uidvalidity, last_uid, updated_at FROM mail_sync_state WHERE account_id = ? AND folder = ?',
          [account.id, account.folder],
        )
      : null;
    res.json({
      account: toAccountDto(account),
      syncState: state
        ? { uidValidity: state.uidvalidity, lastUid: Number(state.last_uid), updatedAt: state.updated_at }
        : null,
      schedulerEnabled: config.mail.schedulerEnabled,
    });
  });

  router.post('/test', async (req: Request, res: Response) => {
    requireAdmin(req);
    const result = await testConnection(config, req.body ?? {});
    res.json(result);
  });

  router.post('/account', async (req: Request, res: Response) => {
    const auth = requireAdmin(req);
    const account = await saveMailAccount(db, config, auth.workspaceId, auth.user.id, req.body ?? {});
    res.status(201).json({ account: toAccountDto(account) });
  });

  router.patch('/account', async (req: Request, res: Response) => {
    const auth = requireAdmin(req);
    const account = await getMailAccount(db, auth.workspaceId);
    if (!account) throw notFound('尚未配置邮箱');
    if (req.body?.enabled !== undefined) {
      await setMailAccountEnabled(db, auth.workspaceId, Boolean(req.body.enabled));
    }
    if (req.body?.intervalMinutes !== undefined) {
      await updateMailSchedule(db, auth.workspaceId, { intervalMinutes: req.body.intervalMinutes });
    }
    const updated = await getMailAccount(db, auth.workspaceId);
    res.json({ account: toAccountDto(updated) });
  });

  router.post('/sync', async (req: Request, res: Response) => {
    const auth = requireAdmin(req);
    const account = await getMailAccount(db, auth.workspaceId);
    if (!account) throw badRequest('尚未配置邮箱');
    void runMailSync(db, config, queue, account.id);
    res.status(202).json({ started: true });
  });

  router.get('/messages', async (req: Request, res: Response) => {
    const auth = requireAdmin(req);
    const page = typeof req.query.page === 'string' ? Number.parseInt(req.query.page, 10) : 1;
    const pageSize = typeof req.query.pageSize === 'string' ? Number.parseInt(req.query.pageSize, 10) : 20;
    res.json(await listMailMessages(db, auth.workspaceId, { page, pageSize }));
  });

  router.post('/attachments/:id/retry', async (req: Request, res: Response) => {
    const auth = requireAdmin(req);
    const id = String(req.params.id ?? '');
    const result = await retryMailAttachment(db, config, queue, auth.workspaceId, id);
    res.json(result);
  });

  return router;
}
