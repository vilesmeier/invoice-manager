import { Router, type Request, type Response } from 'express';
import type { AppConfig } from '../../config.ts';
import type { Database } from '../../db/index.ts';
import { ApiError, notFound, unauthorized } from '../../domain/errors.ts';
import { findFuzzyDuplicates } from '../../domain/dedupe.ts';
import { getInvoiceDetail, listInvoices, type RecognitionStatus } from '../../domain/invoices.ts';
import { listProjects } from '../../domain/projects.ts';
import { REIMBURSEMENT_STATUSES } from '../../domain/reimbursement.ts';
import type { ReimbursementStatus } from '../../domain/reimbursement.ts';
import { summarizeAllProjects, summarizeProject } from '../../domain/summary.ts';
import { resolveApiToken, type ResolvedToken } from '../../domain/tokens.ts';
import { formatCents } from '../../domain/money.ts';

export interface McpRequestAuth {
  token: ResolvedToken;
}

function requireMcpToken(req: Request): McpRequestAuth {
  const auth = (req as Request & { mcpAuth?: McpRequestAuth }).mcpAuth;
  if (!auth) throw unauthorized('缺少或无效的 MCP 凭据');
  return auth;
}

function invoiceUrl(config: AppConfig, id: string): string {
  return `${config.appBaseUrl}/#/invoices/${id}`;
}

function projectUrl(config: AppConfig, id: string): string {
  return `${config.appBaseUrl}/#/projects/${id}`;
}

function compactInvoice(config: AppConfig, item: {
  id: string;
  invoiceNumber: string | null;
  invoiceTypeLabel: string;
  issueDate: string | null;
  sellerName: string | null;
  totalCents: number | null;
  reimbursementStatus: string;
  reimbursementStatusLabel: string;
  recognitionStatus: string;
  recognitionStatusLabel: string;
  projectId: string | null;
  projectName: string | null;
}): Record<string, unknown> {
  return {
    id: item.id,
    invoiceNumber: item.invoiceNumber,
    invoiceType: item.invoiceTypeLabel,
    issueDate: item.issueDate,
    sellerName: item.sellerName,
    totalYuan: item.totalCents === null ? null : formatCents(item.totalCents),
    reimbursementStatus: item.reimbursementStatus,
    reimbursementStatusLabel: item.reimbursementStatusLabel,
    recognitionStatus: item.recognitionStatus,
    recognitionStatusLabel: item.recognitionStatusLabel,
    projectId: item.projectId,
    projectName: item.projectName,
    url: invoiceUrl(config, item.id),
  };
}

const RECOGNITION_VALUES = ['pending', 'recognizing', 'needs_review', 'confirmed', 'failed'];

export function mcpRoutes(db: Database, config: AppConfig): Router {
  const router = Router();

  // Bearer Token 鉴权：只读 scope
  router.use(async (req: Request, _res: Response, next) => {
    const token = await resolveApiToken(db, req.headers.authorization ?? null);
    if (token) {
      if (!token.scopes.includes('read')) {
        throw new ApiError(403, 'forbidden', '该凭据没有只读权限');
      }
      (req as Request & { mcpAuth?: McpRequestAuth }).mcpAuth = { token };
    }
    next();
  });

  router.get('/ping', async (req: Request, res: Response) => {
    const auth = requireMcpToken(req);
    res.json({ ok: true, workspaceId: auth.token.workspaceId, scopes: auth.token.scopes });
  });

  router.get('/projects', async (req: Request, res: Response) => {
    const auth = requireMcpToken(req);
    const projects = await listProjects(db, auth.token.workspaceId, { includeArchived: true });
    const summaries = await summarizeAllProjects(db, auth.token.workspaceId);
    const byId = new Map(summaries.map((summary) => [summary.projectId, summary]));
    res.json({
      items: projects.map((project) => ({
        id: project.id,
        name: project.name,
        code: project.code,
        status: project.status,
        invoiceCount: byId.get(project.id)?.invoiceCount ?? 0,
        totalYuan: formatCents(byId.get(project.id)?.totalCents ?? 0),
        pendingArrivalYuan: formatCents(byId.get(project.id)?.pendingArrivalCents ?? 0),
        url: projectUrl(config, project.id),
      })),
    });
  });

  router.get('/invoices', async (req: Request, res: Response) => {
    const auth = requireMcpToken(req);
    const page = typeof req.query.page === 'string' ? Number.parseInt(req.query.page, 10) : 1;
    const pageSize = typeof req.query.pageSize === 'string' ? Number.parseInt(req.query.pageSize, 10) : 20;
    const recognition = typeof req.query.recognitionStatus === 'string'
      ? req.query.recognitionStatus.split(',').filter((value) => RECOGNITION_VALUES.includes(value))
      : undefined;
    const reimbursement = typeof req.query.reimbursementStatus === 'string'
      ? req.query.reimbursementStatus
          .split(',')
          .filter((value): value is ReimbursementStatus =>
            (REIMBURSEMENT_STATUSES as readonly string[]).includes(value),
          )
      : undefined;

    const result = await listInvoices(db, auth.token.workspaceId, {
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
      recognitionStatus: recognition as RecognitionStatus[] | undefined,
      reimbursementStatus: reimbursement,
      issueDateFrom: typeof req.query.issueDateFrom === 'string' ? req.query.issueDateFrom : undefined,
      issueDateTo: typeof req.query.issueDateTo === 'string' ? req.query.issueDateTo : undefined,
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? Math.min(100, Math.max(1, pageSize)) : 20,
    });
    res.json({
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      items: result.items.map((item) => compactInvoice(config, item)),
    });
  });

  router.get('/invoices/:id', async (req: Request, res: Response) => {
    const auth = requireMcpToken(req);
    const detail = await getInvoiceDetail(db, auth.token.workspaceId, String(req.params.id));
    if (!detail) throw notFound('发票不存在');
    res.json({
      id: detail.id,
      invoiceType: detail.invoiceTypeLabel,
      invoiceCode: detail.invoiceCode,
      invoiceNumber: detail.invoiceNumber,
      issueDate: detail.issueDate,
      buyerName: detail.buyerName,
      sellerName: detail.sellerName,
      amountExclTaxYuan: detail.amountExclTaxCents === null ? null : formatCents(detail.amountExclTaxCents),
      taxYuan: detail.taxCents === null ? null : formatCents(detail.taxCents),
      totalYuan: detail.totalCents === null ? null : formatCents(detail.totalCents),
      remark: detail.remark,
      projectId: detail.projectId,
      projectName: detail.projectName,
      recognitionStatus: detail.recognitionStatus,
      reimbursementStatus: detail.reimbursementStatus,
      reimbursementStatusLabel: detail.reimbursementStatusLabel,
      reimbursedAmountYuan:
        detail.reimbursedAmountCents === null ? null : formatCents(detail.reimbursedAmountCents),
      reimbursementDate: detail.reimbursementDate,
      arrivedAmountYuan: detail.arrivedAmountCents === null ? null : formatCents(detail.arrivedAmountCents),
      arrivalDate: detail.arrivalDate,
      items: detail.items.map((item) => ({
        name: item.name,
        spec: item.spec,
        unit: item.unit,
        quantity: item.quantityText,
        unitPrice: item.unitPriceText,
        taxRate: item.taxRateText,
        amountYuan: item.amountCents === null ? null : formatCents(item.amountCents),
      })),
      url: invoiceUrl(config, detail.id),
    });
  });

  router.get('/invoices/:id/duplicates', async (req: Request, res: Response) => {
    const auth = requireMcpToken(req);
    const detail = await getInvoiceDetail(db, auth.token.workspaceId, String(req.params.id));
    if (!detail) throw notFound('发票不存在');
    const fuzzy = await findFuzzyDuplicates(
      db,
      auth.token.workspaceId,
      {
        sellerName: detail.sellerName,
        sellerTaxId: detail.sellerTaxId,
        issueDate: detail.issueDate,
        totalCents: detail.totalCents,
      },
      detail.id,
    );
    res.json({
      invoiceId: detail.id,
      suspects: fuzzy.map((item) => ({
        id: item.id,
        invoiceNumber: item.invoiceNumber,
        issueDate: item.issueDate,
        totalYuan: item.totalCents === null ? null : formatCents(item.totalCents),
        projectId: item.projectId,
        url: invoiceUrl(config, item.id),
      })),
      explanation: fuzzy.length
        ? '同销方、同开票日期、同价税合计，可能为同一张票的不同文件或重复报销'
        : '未发现同销方 + 同日 + 同金额的疑似重复',
    });
  });

  router.get('/projects/:id/summary', async (req: Request, res: Response) => {
    const auth = requireMcpToken(req);
    const summary = await summarizeProject(db, auth.token.workspaceId, String(req.params.id));
    if (!summary) throw notFound('项目不存在');
    res.json({
      projectId: summary.projectId,
      name: summary.name,
      status: summary.status,
      invoiceCount: summary.invoiceCount,
      totalYuan: formatCents(summary.totalCents),
      registeredYuan: formatCents(summary.registeredCents),
      pendingArrivalYuan: formatCents(summary.pendingArrivalCents),
      arrivedYuan: formatCents(summary.arrivedCents),
      statusCounts: summary.statusCounts,
      url: projectUrl(config, summary.projectId ?? ''),
    });
  });

  router.get('/pending-arrivals', async (req: Request, res: Response) => {
    const auth = requireMcpToken(req);
    const filters = {
      reimbursementStatus: ['reimbursed'] as ReimbursementStatus[],
      projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
      page: 1,
      pageSize: 100,
    };
    const result = await listInvoices(db, auth.token.workspaceId, filters);
    const totalCents = result.items.reduce((sum, item) => sum + (item.reimbursedAmountCents ?? 0), 0);
    res.json({
      count: result.total,
      pendingArrivalYuan: formatCents(totalCents),
      items: result.items.map((item) => ({
        id: item.id,
        invoiceNumber: item.invoiceNumber,
        sellerName: item.sellerName,
        projectName: item.projectName,
        reimbursedAmountYuan:
          item.reimbursedAmountCents === null ? null : formatCents(item.reimbursedAmountCents),
        reimbursementDate: item.reimbursementDate,
        url: invoiceUrl(config, item.id),
      })),
    });
  });

  return router;
}
