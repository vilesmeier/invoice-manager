import { accessSync, constants, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import type { AppConfig } from '../../config.ts';
import type { Database } from '../../db/index.ts';
import { INVOICE_TYPES, INVOICE_TYPE_LABELS } from '../../domain/invoice-number.ts';
import { RECOGNITION_LABELS, RECOGNITION_SOURCES, RECOGNITION_SOURCE_LABELS } from '../../domain/invoices.ts';
import { REIMBURSEMENT_LABELS } from '../../domain/reimbursement.ts';
import { summarizeWorkspace } from '../../domain/summary.ts';
import { requireAuth } from '../auth.ts';

const VERSION = process.env.APP_VERSION ?? '0.1.0';

export function systemRoutes(db: Database, config: AppConfig): Router {
  const router = Router();

  router.get('/healthz', async (_req: Request, res: Response) => {
    const checks: Record<string, { ok: boolean; detail?: string }> = {};
    try {
      await db.get('SELECT 1 AS ok');
      checks.db = { ok: true };
    } catch (error) {
      checks.db = { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
    try {
      accessSync(config.storageDir, constants.W_OK);
      const probe = join(config.storageDir, `.health-${process.pid}`);
      writeFileSync(probe, 'ok');
      unlinkSync(probe);
      checks.storage = { ok: true };
    } catch (error) {
      checks.storage = { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
    const ok = Object.values(checks).every((check) => check.ok);
    res.status(ok ? 200 : 503).json({
      status: ok ? 'ok' : 'degraded',
      version: VERSION,
      time: new Date().toISOString(),
      checks,
    });
  });

  router.get('/api/meta', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    res.json({
      version: VERSION,
      workspace: { id: auth.workspaceId, name: auth.workspaceName },
      user: { id: auth.user.id, name: auth.user.name, email: auth.user.email, role: auth.role },
      invoiceTypes: INVOICE_TYPES.map((value) => ({ value, label: INVOICE_TYPE_LABELS[value] })),
      recognitionStatuses: Object.entries(RECOGNITION_LABELS).map(([value, label]) => ({ value, label })),
      recognitionSources: RECOGNITION_SOURCES.map((value) => ({
        value,
        label: RECOGNITION_SOURCE_LABELS[value],
      })),
      reimbursementStatuses: Object.entries(REIMBURSEMENT_LABELS).map(([value, label]) => ({ value, label })),
      limits: {
        maxUploadMb: Math.round(config.upload.maxFileBytes / 1024 / 1024),
        maxFiles: config.upload.maxFiles,
        maxPages: config.upload.maxPages,
      },
      features: {
        ocr: config.ocr.enabled,
        vision: config.vision.enabled,
        authMode: config.auth.mode,
      },
    });
  });

  router.get('/api/workspace/summary', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    res.json(await summarizeWorkspace(db, auth.workspaceId));
  });

  return router;
}
