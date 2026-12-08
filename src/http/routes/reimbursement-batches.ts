import { Router, type Request, type Response } from 'express';
import type { Database } from '../../db/index.ts';
import { badRequest, notFound } from '../../domain/errors.ts';
import {
  addInvoicesToReimbursementBatch,
  createReimbursementBatch,
  getReimbursementBatch,
  listReimbursementBatches,
  registerReimbursementBatch,
  reimbursementBatchCsv,
  removeInvoiceFromReimbursementBatch,
  updateReimbursementBatch,
  updateReimbursementBatchInvoiceAmount,
} from '../../domain/reimbursement-batches.ts';
import { nowIso } from '../../util/time.ts';
import { requireAuth } from '../auth.ts';
import { sendCsv } from '../csv.ts';
import { param } from '../params.ts';

export function reimbursementBatchRoutes(db: Database): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    res.json(await listReimbursementBatches(db, auth.workspaceId, { projectId, status }));
  });

  router.post('/', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const batch = await createReimbursementBatch(db, auth.workspaceId, auth.user, req.body ?? {});
    res.status(201).json(batch);
  });

  router.get('/:id/csv', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const result = await reimbursementBatchCsv(db, auth.workspaceId, param(req, 'id'));
    if (!result) throw notFound('报销批次不存在');
    if (result.batch.status !== 'registered') {
      throw badRequest('批次登记后才能导出 CSV');
    }
    const date = (result.batch.reimbursementDate ?? nowIso().slice(0, 10)).slice(0, 10);
    sendCsv(res, result.rows, {
      asciiName: `reimbursement-batch-${date}.csv`,
      displayName: `${result.batch.name}-${date}.csv`,
    });
  });

  router.get('/:id', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const batch = await getReimbursementBatch(db, auth.workspaceId, param(req, 'id'));
    if (!batch) throw notFound('报销批次不存在');
    res.json(batch);
  });

  router.patch('/:id', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const batch = await updateReimbursementBatch(
      db,
      auth.workspaceId,
      auth.user,
      param(req, 'id'),
      req.body ?? {},
    );
    res.json(batch);
  });

  router.post('/:id/invoices', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const batch = await addInvoicesToReimbursementBatch(
      db,
      auth.workspaceId,
      auth.user,
      param(req, 'id'),
      req.body ?? {},
    );
    res.json(batch);
  });

  router.patch('/:id/invoices/:invoiceId', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const batch = await updateReimbursementBatchInvoiceAmount(
      db,
      auth.workspaceId,
      auth.user,
      param(req, 'id'),
      param(req, 'invoiceId'),
      req.body ?? {},
    );
    res.json(batch);
  });

  router.delete('/:id/invoices/:invoiceId', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const batch = await removeInvoiceFromReimbursementBatch(
      db,
      auth.workspaceId,
      auth.user,
      param(req, 'id'),
      param(req, 'invoiceId'),
    );
    res.json(batch);
  });

  router.post('/:id/register', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const batch = await registerReimbursementBatch(
      db,
      auth.workspaceId,
      auth.user,
      param(req, 'id'),
      req.body ?? {},
    );
    res.json(batch);
  });

  return router;
}
