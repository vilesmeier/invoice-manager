import { Router, type Request, type Response } from 'express';
import type { AppConfig } from '../../config.ts';
import type { Database } from '../../db/index.ts';
import { badRequest, notFound } from '../../domain/errors.ts';
import {
  addInvoicesToReimbursementBatch,
  correctReimbursementBatchArrival,
  createReimbursementBatch,
  getReimbursementBatch,
  listReimbursementBatches,
  registerReimbursementBatch,
  registerReimbursementBatchArrival,
  reimbursementBatchCsv,
  removeInvoiceFromReimbursementBatch,
  reverseReimbursementBatchArrival,
  updateReimbursementBatch,
  updateReimbursementBatchInvoiceAmount,
} from '../../domain/reimbursement-batches.ts';
import {
  buildBatchDeliveryZip,
  buildBatchOriginalsZip,
  buildBatchXlsx,
  buildReimbursementBatchDeliverySnapshot,
  type BatchDeliverySnapshot,
} from '../../domain/reimbursement-batch-delivery.ts';
import { nowIso } from '../../util/time.ts';
import { requireAuth } from '../auth.ts';
import { sendCsv } from '../csv.ts';
import { sendBinary } from '../download.ts';
import { param } from '../params.ts';

export function reimbursementBatchRoutes(db: Database, config: AppConfig): Router {
  const router = Router();

  async function deliverySnapshot(req: Request): Promise<BatchDeliverySnapshot> {
    const auth = requireAuth(req);
    const snapshot = await buildReimbursementBatchDeliverySnapshot(
      db,
      config,
      auth.workspaceId,
      param(req, 'id'),
      auth.user,
    );
    if (!snapshot) throw notFound('报销批次不存在');
    if (snapshot.batch.status !== 'registered') {
      throw badRequest('批次登记后才能导出财务交付包');
    }
    return snapshot;
  }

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

  router.get('/:id/export', async (req: Request, res: Response) => {
    const snapshot = await deliverySnapshot(req);
    const date = (snapshot.batch.reimbursementDate ?? snapshot.exportedAt.slice(0, 10)).slice(0, 10);
    sendBinary(res, buildBatchDeliveryZip(snapshot), {
      contentType: 'application/zip',
      asciiName: `reimbursement-batch-${date}-delivery.zip`,
      displayName: `${snapshot.batch.name}-财务交付包-${date}.zip`,
    });
  });

  router.get('/:id/export.xlsx', async (req: Request, res: Response) => {
    const snapshot = await deliverySnapshot(req);
    const date = (snapshot.batch.reimbursementDate ?? snapshot.exportedAt.slice(0, 10)).slice(0, 10);
    sendBinary(res, buildBatchXlsx(snapshot), {
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      asciiName: `reimbursement-batch-${date}.xlsx`,
      displayName: `${snapshot.batch.name}-${date}.xlsx`,
    });
  });

  router.get('/:id/originals.zip', async (req: Request, res: Response) => {
    const snapshot = await deliverySnapshot(req);
    const date = (snapshot.batch.reimbursementDate ?? snapshot.exportedAt.slice(0, 10)).slice(0, 10);
    sendBinary(res, buildBatchOriginalsZip(snapshot), {
      contentType: 'application/zip',
      asciiName: `reimbursement-batch-${date}-originals.zip`,
      displayName: `${snapshot.batch.name}-原件-${date}.zip`,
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

  router.post('/:id/arrivals', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const batch = await registerReimbursementBatchArrival(
      db,
      auth.workspaceId,
      auth.user,
      param(req, 'id'),
      req.body ?? {},
    );
    res.status(201).json(batch);
  });

  router.post('/:id/arrivals/:arrivalId/correct', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const batch = await correctReimbursementBatchArrival(
      db,
      auth.workspaceId,
      auth.user,
      param(req, 'id'),
      param(req, 'arrivalId'),
      req.body ?? {},
    );
    res.json(batch);
  });

  router.post('/:id/arrivals/:arrivalId/reverse', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const batch = await reverseReimbursementBatchArrival(
      db,
      auth.workspaceId,
      auth.user,
      param(req, 'id'),
      param(req, 'arrivalId'),
      req.body ?? {},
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
