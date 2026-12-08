import { createHash } from 'node:crypto';
import { createReadStream, existsSync, writeFileSync } from 'node:fs';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import type { AppConfig } from '../../config.ts';
import type { Database } from '../../db/index.ts';
import { badRequest, notFound, payloadTooLarge } from '../../domain/errors.ts';
import { findFileBySha } from '../../domain/dedupe.ts';
import {
  INVOICE_CSV_HEADERS,
  assignProject,
  confirmInvoice,
  createUploadedInvoice,
  deleteInvoice,
  getInvoiceDetail,
  invoiceCsvRows,
  listInvoices,
  listInvoicesForExport,
  resetRecognition,
  updateInvoiceFields,
  updateReimbursement,
  type InvoiceFilters,
  type InvoicePatch,
  type RecognitionStatus,
} from '../../domain/invoices.ts';
import { RECOGNITION_STATUSES } from '../../domain/invoices.ts';
import { REIMBURSEMENT_STATUSES, type ReimbursementStatus } from '../../domain/reimbursement.ts';
import { countPdfPages } from '../../pdf/text.ts';
import {
  absoluteStoragePath,
  buildStoragePath,
  ensureParentDir,
  type RecognitionQueue,
} from '../../pdf/recognize.ts';
import { requireAdmin, requireAuth } from '../auth.ts';
import { param } from '../params.ts';
import { newId, nowIso } from '../../util/time.ts';

function normalizeOriginalName(name: string): string {
  const withoutPath = name.split(/[\\/]/).pop() ?? name;
  if (/[\u0080-\u00ff]/.test(withoutPath)) {
    const decoded = Buffer.from(withoutPath, 'latin1').toString('utf8');
    if (!decoded.includes('\uFFFD') && /[\u4e00-\u9fa5]/.test(decoded)) return decoded.slice(0, 200);
  }
  return withoutPath.slice(0, 200);
}

function parseCsvParam(value: unknown): string[] | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseFilters(query: Request['query']): InvoiceFilters {
  const filters: InvoiceFilters = {};
  const project = typeof query.projectId === 'string' ? query.projectId : undefined;
  if (project === 'inbox') filters.projectId = null;
  else if (project) filters.projectId = project;

  const recognition = parseCsvParam(query.recognitionStatus);
  if (recognition) {
    filters.recognitionStatus = recognition.filter((item): item is RecognitionStatus =>
      (RECOGNITION_STATUSES as readonly string[]).includes(item),
    );
  }
  const reimbursement = parseCsvParam(query.reimbursementStatus);
  if (reimbursement) {
    filters.reimbursementStatus = reimbursement.filter((item): item is ReimbursementStatus =>
      (REIMBURSEMENT_STATUSES as readonly string[]).includes(item),
    );
  }
  if (typeof query.q === 'string') filters.q = query.q;
  if (typeof query.issueDateFrom === 'string') filters.issueDateFrom = query.issueDateFrom;
  if (typeof query.issueDateTo === 'string') filters.issueDateTo = query.issueDateTo;
  if (typeof query.page === 'string') filters.page = Number.parseInt(query.page, 10) || 1;
  if (typeof query.pageSize === 'string') filters.pageSize = Number.parseInt(query.pageSize, 10) || 50;
  return filters;
}

function escapeCsv(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function invoiceRoutes(
  db: Database,
  config: AppConfig,
  queue: RecognitionQueue,
): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.upload.maxFileBytes, files: config.upload.maxFiles },
  });

  router.post('/upload', upload.array('files', config.upload.maxFiles), async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (!files.length) throw badRequest('请选择要上传的 PDF 文件');

    const results: Array<Record<string, unknown>> = [];
    for (const file of files) {
      const originalName = normalizeOriginalName(file.originalname);
      const buffer = file.buffer;

      if (buffer.length < 5 || buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
        results.push({ fileName: originalName, status: 'rejected', message: '不是有效的 PDF 文件' });
        continue;
      }
      if (buffer.length > config.upload.maxFileBytes) {
        results.push({
          fileName: originalName,
          status: 'rejected',
          message: `文件超过 ${Math.round(config.upload.maxFileBytes / 1024 / 1024)}MB 限制`,
        });
        continue;
      }

      const sha256 = createHash('sha256').update(buffer).digest('hex');
      const duplicate = await findFileBySha(db, workspaceId(auth), sha256);
      if (duplicate) {
        results.push({
          fileName: originalName,
          status: 'duplicate',
          message: '该 PDF 已上传过（文件 SHA-256 相同）',
          existingInvoiceId: duplicate.id,
          existingInvoiceNumber: duplicate.invoiceNumber,
          existingOriginalName: duplicate.originalName,
        });
        continue;
      }

      let pageCount: number;
      try {
        pageCount = await countPdfPages(new Uint8Array(buffer));
      } catch (error) {
        results.push({
          fileName: originalName,
          status: 'rejected',
          message: `PDF 解析失败：${error instanceof Error ? error.message : String(error)}`,
        });
        continue;
      }
      if (pageCount > config.upload.maxPages) {
        results.push({
          fileName: originalName,
          status: 'rejected',
          message: `PDF 页数 ${pageCount} 超过限制 ${config.upload.maxPages} 页`,
        });
        continue;
      }

      const fileId = newId();
      const storagePath = buildStoragePath(auth.workspaceId, fileId);
      const absolutePath = absoluteStoragePath(config, storagePath);
      ensureParentDir(absolutePath);
      writeFileSync(absolutePath, buffer);

      const created = await createUploadedInvoice(db, {
        workspaceId: auth.workspaceId,
        userId: auth.user.id,
        actorName: auth.user.name,
        storagePath,
        originalName,
        sha256,
        sizeBytes: buffer.length,
        mimeType: 'application/pdf',
        pageCount,
      });
      queue.enqueue({ workspaceId: auth.workspaceId, invoiceId: created.invoiceId, trigger: 'upload' });
      results.push({
        fileName: originalName,
        status: 'accepted',
        invoiceId: created.invoiceId,
        pageCount,
      });
    }

    res.status(200).json({
      results,
      accepted: results.filter((item) => item.status === 'accepted').length,
      duplicates: results.filter((item) => item.status === 'duplicate').length,
      rejected: results.filter((item) => item.status === 'rejected').length,
    });
  });

  router.get('/export.csv', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const items = await listInvoicesForExport(db, auth.workspaceId, parseFilters(req.query));
    const rows = [INVOICE_CSV_HEADERS, ...invoiceCsvRows(items)];
    const csv = rows.map((row) => row.map(escapeCsv).join(',')).join('\r\n');
    const date = nowIso().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="invoices-${date}.csv"; filename*=UTF-8''${encodeURIComponent(`发票台账-${date}.csv`)}`,
    );
    res.send(`\uFEFF${csv}`);
  });

  router.get('/', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const result = await listInvoices(db, auth.workspaceId, parseFilters(req.query));
    res.json(result);
  });

  router.post('/bulk/project', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const invoiceIds = Array.isArray(req.body?.invoiceIds)
      ? req.body.invoiceIds.filter((id: unknown): id is string => typeof id === 'string')
      : [];
    const projectId =
      req.body?.projectId === null || req.body?.projectId === undefined
        ? null
        : String(req.body.projectId);
    const changed = await assignProject(db, auth.workspaceId, auth.user, invoiceIds, projectId);
    res.json({ changed });
  });

  router.get('/:id', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const detail = await getInvoiceDetail(db, auth.workspaceId, param(req, 'id'));
    if (!detail) throw notFound('发票不存在');
    res.json(detail);
  });

  router.get('/:id/original', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    await streamOriginal(db, config, auth.workspaceId, param(req, 'id'), res, 'inline');
  });

  router.get('/:id/download', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    await streamOriginal(db, config, auth.workspaceId, param(req, 'id'), res, 'attachment');
  });

  router.patch('/:id', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const detail = await updateInvoiceFields(
      db,
      auth.workspaceId,
      { id: auth.user.id, name: auth.user.name },
      param(req, 'id'),
      (req.body ?? {}) as InvoicePatch,
    );
    res.json(detail);
  });

  router.post('/:id/confirm', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const detail = await confirmInvoice(
      db,
      auth.workspaceId,
      { id: auth.user.id, name: auth.user.name },
      param(req, 'id'),
      (req.body ?? {}) as InvoicePatch,
    );
    res.json(detail);
  });

  router.post('/:id/retry', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    await resetRecognition(db, auth.workspaceId, param(req, 'id'), auth.user);
    queue.enqueue({ workspaceId: auth.workspaceId, invoiceId: param(req, 'id'), trigger: 'retry' });
    res.json({ ok: true });
  });

  router.post('/:id/reimbursement', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const detail = await updateReimbursement(
      db,
      auth.workspaceId,
      { id: auth.user.id, name: auth.user.name },
      param(req, 'id'),
      req.body ?? {},
    );
    res.json(detail);
  });

  router.delete('/:id', async (req: Request, res: Response) => {
    const auth = requireAdmin(req);
    const result = await deleteInvoice(db, auth.workspaceId, param(req, 'id'));
    if (result.storagePath) {
      const absolute = absoluteStoragePath(config, result.storagePath);
      try {
        const { unlinkSync } = await import('node:fs');
        if (existsSync(absolute)) unlinkSync(absolute);
      } catch {
        // 原件删除失败不影响记录删除结果
      }
    }
    res.json({ ok: true });
  });

  return router;
}

function workspaceId(auth: { workspaceId: string }): string {
  return auth.workspaceId;
}

async function streamOriginal(
  db: Database,
  config: AppConfig,
  workspaceIdValue: string,
  invoiceId: string,
  res: Response,
  disposition: 'inline' | 'attachment',
): Promise<void> {
  const row = await db.get<{ storage_path: string; original_name: string; mime_type: string }>(
    'SELECT storage_path, original_name, mime_type FROM invoice_files WHERE workspace_id = ? AND invoice_id = ?',
    [workspaceIdValue, invoiceId],
  );
  if (!row) throw notFound('原件不存在');
  const absolute = absoluteStoragePath(config, row.storage_path);
  if (!existsSync(absolute)) throw notFound('原件文件缺失，请检查挂载目录');

  res.setHeader('Content-Type', row.mime_type || 'application/pdf');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (disposition === 'inline') {
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(row.original_name)}`);
  } else {
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="invoice.pdf"; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
    );
  }
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(absolute);
    stream.on('error', (error) => {
      if (!res.headersSent) {
        reject(error);
      } else {
        res.end();
      }
    });
    stream.on('end', () => resolve());
    res.on('close', () => resolve());
    stream.pipe(res);
  }).catch((error: unknown) => {
    throw payloadTooLarge(error instanceof Error ? error.message : '原件读取失败');
  });
}
