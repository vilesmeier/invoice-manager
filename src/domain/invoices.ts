import type { Database } from '../db/index.ts';
import { isUniqueViolation } from '../db/index.ts';
import type { ParsedInvoice } from '../pdf/fields.ts';
import { badRequest, conflict, notFound } from './errors.ts';
import {
  INVOICE_TYPE_LABELS,
  checkInvoiceNumber,
  computeDedupKey,
  isInvoiceType,
  normalizeInvoiceCode,
  normalizeInvoiceNumber,
  normalizeTaxId,
} from './invoice-number.ts';
import type { InvoiceType } from './invoice-number.ts';
import { findFuzzyDuplicates, findInvoiceByDedupKey, type DuplicateMatch } from './dedupe.ts';
import {
  reimbursementStatusLabel,
  applyReimbursementTransition,
  isReimbursementStatus,
  type ReimbursementStatus,
} from './reimbursement.ts';
import type { ReimbursementInput } from './reimbursement.ts';
import { assertAssignableProject } from './projects.ts';
import { formatCents } from './money.ts';
import { isValidDate, newId, nowIso } from '../util/time.ts';

export const RECOGNITION_STATUSES = [
  'pending',
  'recognizing',
  'needs_review',
  'confirmed',
  'failed',
] as const;
export type RecognitionStatus = (typeof RECOGNITION_STATUSES)[number];

export const RECOGNITION_LABELS: Record<RecognitionStatus, string> = {
  pending: '待处理',
  recognizing: '识别中',
  needs_review: '待核对',
  confirmed: '已确认',
  failed: '识别失败',
};

export const RECOGNITION_SOURCES = ['text_layer', 'ocr', 'vision', 'manual'] as const;
export type RecognitionSource = (typeof RECOGNITION_SOURCES)[number];

export const RECOGNITION_SOURCE_LABELS: Record<RecognitionSource, string> = {
  text_layer: 'PDF 文字层',
  ocr: 'DeepSeek OCR',
  vision: '视觉模型',
  manual: '人工录入',
};

export interface InvoiceRow {
  id: string;
  workspace_id: string;
  project_id: string | null;
  file_id: string | null;
  invoice_type: string | null;
  invoice_code: string | null;
  invoice_number: string | null;
  issue_date: string | null;
  buyer_name: string | null;
  buyer_tax_id: string | null;
  seller_name: string | null;
  seller_tax_id: string | null;
  amount_excl_tax_cents: number | null;
  tax_cents: number | null;
  total_cents: number | null;
  remark: string | null;
  issuer_name: string | null;
  extension_json: string | null;
  recognition_status: RecognitionStatus;
  recognition_source: string | null;
  recognition_error_code: string | null;
  recognition_error: string | null;
  field_sources_json: string | null;
  field_conflicts_json: string | null;
  manual_fields_json: string | null;
  dedup_key: string | null;
  reimbursement_status: ReimbursementStatus;
  reimbursed_amount_cents: number | null;
  reimbursement_date: string | null;
  arrival_date: string | null;
  arrived_amount_cents: number | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
  created_by: string | null;
  created_at: string;
  source: string;
  source_meta_json: string | null;
  updated_at: string;
}

export interface InvoiceJoinedRow extends InvoiceRow {
  project_name: string | null;
  original_name: string | null;
  size_bytes: number | null;
  sha256: string | null;
  page_count: number | null;
  file_created_at: string | null;
}

export interface InvoiceFileDto {
  id: string;
  originalName: string;
  sizeBytes: number;
  sha256: string;
  pageCount: number | null;
  uploadedAt: string;
}

export interface InvoiceItemDto {
  lineNo: number;
  name: string | null;
  spec: string | null;
  unit: string | null;
  quantityText: string | null;
  unitPriceText: string | null;
  taxRateText: string | null;
  amountCents: number | null;
}

export interface InvoiceEventDto {
  id: string;
  action: string;
  actorName: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

export interface InvoiceDto {
  id: string;
  projectId: string | null;
  projectName: string | null;
  source: 'upload' | 'email';
  sourceLabel: string;
  sourceMeta: Record<string, unknown> | null;
  invoiceType: InvoiceType | null;
  invoiceTypeLabel: string;
  invoiceCode: string | null;
  invoiceNumber: string | null;
  issueDate: string | null;
  buyerName: string | null;
  buyerTaxId: string | null;
  sellerName: string | null;
  sellerTaxId: string | null;
  amountExclTaxCents: number | null;
  taxCents: number | null;
  totalCents: number | null;
  remark: string | null;
  issuerName: string | null;
  extension: Record<string, string>;
  recognitionStatus: RecognitionStatus;
  recognitionStatusLabel: string;
  recognitionSource: RecognitionSource | null;
  recognitionSourceLabel: string | null;
  recognitionError: { code: string | null; message: string | null } | null;
  fieldSources: Record<string, string>;
  fieldConflicts: Record<string, string[]>;
  manualFields: string[];
  missingFields: string[];
  reimbursementStatus: ReimbursementStatus;
  reimbursementStatusLabel: string;
  reimbursedAmountCents: number | null;
  reimbursementDate: string | null;
  arrivalDate: string | null;
  arrivedAmountCents: number | null;
  confirmedAt: string | null;
  createdAt: string;
  updatedAt: string;
  file: InvoiceFileDto | null;
}

export interface InvoiceDetailDto extends InvoiceDto {
  items: InvoiceItemDto[];
  events: InvoiceEventDto[];
  suspects: DuplicateMatch[];
}

export interface InvoiceFilters {
  projectId?: string | null;
  recognitionStatus?: RecognitionStatus[];
  reimbursementStatus?: ReimbursementStatus[];
  q?: string;
  issueDateFrom?: string;
  issueDateTo?: string;
  page?: number;
  pageSize?: number;
}

const INVOICE_SELECT = `
  SELECT i.*, p.name AS project_name,
         f.original_name, f.size_bytes, f.sha256, f.page_count,
         f.created_at AS file_created_at
    FROM invoices i
    LEFT JOIN projects p ON p.id = i.project_id AND p.workspace_id = i.workspace_id
    LEFT JOIN invoice_files f ON f.id = i.file_id
`;

const FIELD_LABELS: Record<string, string> = {
  invoiceType: '票种',
  invoiceCode: '发票代码',
  invoiceNumber: '发票号码',
  issueDate: '开票日期',
  buyerName: '购买方名称',
  buyerTaxId: '购买方税号',
  sellerName: '销售方名称',
  sellerTaxId: '销售方税号',
  amountExclTaxCents: '不含税金额',
  taxCents: '税额',
  totalCents: '价税合计',
  remark: '备注',
  issuerName: '开票人',
};

export function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? field;
}

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function computeMissingFields(row: {
  invoice_type: string | null;
  invoice_number: string | null;
  issue_date: string | null;
  total_cents: number | null;
  seller_name: string | null;
}): string[] {
  const missing: string[] = [];
  if (!row.invoice_type || !isInvoiceType(row.invoice_type)) missing.push('invoiceType');
  if (!row.invoice_number) missing.push('invoiceNumber');
  if (!row.issue_date) missing.push('issueDate');
  if (row.total_cents === null || row.total_cents === undefined) missing.push('totalCents');
  if (!row.seller_name) missing.push('sellerName');
  return missing;
}

function toDto(row: InvoiceJoinedRow): InvoiceDto {
  const type = isInvoiceType(row.invoice_type) ? row.invoice_type : null;
  const recognitionSource = row.recognition_source as RecognitionSource | null;
  const invoiceSource = row.source === 'email' ? 'email' : 'upload';
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    source: invoiceSource,
    sourceLabel: invoiceSource === 'email' ? '邮箱' : '上传',
    sourceMeta: parseJson<Record<string, unknown> | null>(row.source_meta_json, null),
    invoiceType: type,
    invoiceTypeLabel: type ? INVOICE_TYPE_LABELS[type] : '未识别',
    invoiceCode: row.invoice_code,
    invoiceNumber: row.invoice_number,
    issueDate: row.issue_date,
    buyerName: row.buyer_name,
    buyerTaxId: row.buyer_tax_id,
    sellerName: row.seller_name,
    sellerTaxId: row.seller_tax_id,
    amountExclTaxCents: row.amount_excl_tax_cents,
    taxCents: row.tax_cents,
    totalCents: row.total_cents,
    remark: row.remark,
    issuerName: row.issuer_name,
    extension: parseJson<Record<string, string>>(row.extension_json, {}),
    recognitionStatus: row.recognition_status,
    recognitionStatusLabel: RECOGNITION_LABELS[row.recognition_status] ?? row.recognition_status,
    recognitionSource: recognitionSource,
    recognitionSourceLabel: recognitionSource
      ? (RECOGNITION_SOURCE_LABELS[recognitionSource] ?? recognitionSource)
      : null,
    recognitionError:
      row.recognition_error || row.recognition_error_code
        ? { code: row.recognition_error_code, message: row.recognition_error }
        : null,
    fieldSources: parseJson<Record<string, string>>(row.field_sources_json, {}),
    fieldConflicts: parseJson<Record<string, string[]>>(row.field_conflicts_json, {}),
    manualFields: parseJson<string[]>(row.manual_fields_json, []),
    missingFields: computeMissingFields(row),
    reimbursementStatus: row.reimbursement_status,
    reimbursementStatusLabel: reimbursementStatusLabel(
      row.reimbursement_status,
      row.reimbursed_amount_cents,
      row.arrived_amount_cents,
    ),
    reimbursedAmountCents: row.reimbursed_amount_cents,
    reimbursementDate: row.reimbursement_date,
    arrivalDate: row.arrival_date,
    arrivedAmountCents: row.arrived_amount_cents,
    confirmedAt: row.confirmed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    file:
      row.file_id && row.original_name !== null
        ? {
            id: row.file_id,
            originalName: row.original_name,
            sizeBytes: Number(row.size_bytes ?? 0),
            sha256: row.sha256 ?? '',
            pageCount: row.page_count === null ? null : Number(row.page_count),
            uploadedAt: row.file_created_at ?? row.created_at,
          }
        : null,
  };
}

/** 供报销批次等只读场景复用发票 DTO 映射。 */
export function invoiceRowToDto(row: InvoiceJoinedRow): InvoiceDto {
  return toDto(row);
}

export async function recordEvent(
  db: Database,
  input: {
    workspaceId: string;
    invoiceId: string;
    actorUserId: string | null;
    actorName: string | null;
    action: string;
    detail?: Record<string, unknown> | null;
  },
): Promise<void> {
  await db.run(
    `INSERT INTO invoice_events (id, workspace_id, invoice_id, actor_user_id, actor_name, action, detail_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId(),
      input.workspaceId,
      input.invoiceId,
      input.actorUserId,
      input.actorName,
      input.action,
      input.detail ? JSON.stringify(input.detail) : null,
      nowIso(),
    ],
  );
}

function buildFilterClause(
  workspaceId: string,
  filters: InvoiceFilters,
): { clause: string; params: Array<string | number> } {
  const clauses = ['i.workspace_id = ?'];
  const params: Array<string | number> = [workspaceId];

  if (filters.projectId === null || filters.projectId === 'inbox') {
    clauses.push('i.project_id IS NULL');
  } else if (filters.projectId) {
    clauses.push('i.project_id = ?');
    params.push(filters.projectId);
  }
  if (filters.recognitionStatus?.length) {
    clauses.push(`i.recognition_status IN (${filters.recognitionStatus.map(() => '?').join(',')})`);
    params.push(...filters.recognitionStatus);
  }
  if (filters.reimbursementStatus?.length) {
    clauses.push(`i.reimbursement_status IN (${filters.reimbursementStatus.map(() => '?').join(',')})`);
    params.push(...filters.reimbursementStatus);
  }
  if (filters.q) {
    const like = `%${filters.q.trim().toLowerCase()}%`;
    clauses.push(
      '(LOWER(i.invoice_number) LIKE ? OR LOWER(i.invoice_code) LIKE ? OR LOWER(i.seller_name) LIKE ? OR LOWER(i.buyer_name) LIKE ? OR LOWER(i.remark) LIKE ?)',
    );
    params.push(like, like, like, like, like);
  }
  if (filters.issueDateFrom) {
    clauses.push('i.issue_date >= ?');
    params.push(filters.issueDateFrom);
  }
  if (filters.issueDateTo) {
    clauses.push('i.issue_date <= ?');
    params.push(filters.issueDateTo);
  }
  return { clause: clauses.join(' AND '), params };
}

export async function listInvoices(
  db: Database,
  workspaceId: string,
  filters: InvoiceFilters = {},
): Promise<{ items: InvoiceDto[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(5000, Math.max(1, filters.pageSize ?? 50));
  const { clause, params } = buildFilterClause(workspaceId, filters);

  const countRow = await db.get<{ total: number }>(
    `SELECT COUNT(*) AS total FROM invoices i WHERE ${clause}`,
    params,
  );
  const rows = await db.all<InvoiceJoinedRow>(
    `${INVOICE_SELECT} WHERE ${clause}
      ORDER BY CASE i.recognition_status WHEN 'needs_review' THEN 0 WHEN 'pending' THEN 1 WHEN 'recognizing' THEN 2 ELSE 3 END,
               i.issue_date DESC, i.created_at DESC
      LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize],
  );

  return {
    items: rows.map(toDto),
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
  };
}

export async function listInvoicesForExport(
  db: Database,
  workspaceId: string,
  filters: InvoiceFilters = {},
): Promise<InvoiceDto[]> {
  const { clause, params } = buildFilterClause(workspaceId, filters);
  const rows = await db.all<InvoiceJoinedRow>(
    `${INVOICE_SELECT} WHERE ${clause} ORDER BY i.issue_date ASC, i.created_at ASC LIMIT 5000`,
    params,
  );
  return rows.map(toDto);
}

export async function getInvoiceRow(
  db: Database,
  workspaceId: string,
  invoiceId: string,
): Promise<InvoiceJoinedRow | null> {
  const row = await db.get<InvoiceJoinedRow>(
    `${INVOICE_SELECT} WHERE i.workspace_id = ? AND i.id = ?`,
    [workspaceId, invoiceId],
  );
  return row ?? null;
}

export async function getInvoiceRowsByIds(
  db: Database,
  workspaceId: string,
  invoiceIds: string[],
): Promise<InvoiceJoinedRow[]> {
  const ids = [...new Set(invoiceIds.filter(Boolean))];
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  return db.all<InvoiceJoinedRow>(
    `${INVOICE_SELECT} WHERE i.workspace_id = ? AND i.id IN (${placeholders})`,
    [workspaceId, ...ids],
  );
}

export async function getInvoiceDetail(
  db: Database,
  workspaceId: string,
  invoiceId: string,
): Promise<InvoiceDetailDto | null> {
  const row = await getInvoiceRow(db, workspaceId, invoiceId);
  if (!row) return null;

  const itemRows = await db.all<{
    line_no: number;
    name: string | null;
    spec: string | null;
    unit: string | null;
    quantity_text: string | null;
    unit_price_text: string | null;
    tax_rate_text: string | null;
    amount_cents: number | null;
  }>(
    `SELECT line_no, name, spec, unit, quantity_text, unit_price_text, tax_rate_text, amount_cents
       FROM invoice_items WHERE invoice_id = ? ORDER BY line_no ASC`,
    [invoiceId],
  );

  const eventRows = await db.all<{
    id: string;
    action: string;
    actor_name: string | null;
    detail_json: string | null;
    created_at: string;
  }>(
    `SELECT id, action, actor_name, detail_json, created_at
       FROM invoice_events WHERE invoice_id = ? ORDER BY created_at ASC`,
    [invoiceId],
  );

  const suspects = await findFuzzyDuplicates(
    db,
    workspaceId,
    {
      sellerName: row.seller_name,
      sellerTaxId: row.seller_tax_id,
      issueDate: row.issue_date,
      totalCents: row.total_cents,
    },
    invoiceId,
  );

  return {
    ...toDto(row),
    items: itemRows.map((item) => ({
      lineNo: Number(item.line_no),
      name: item.name,
      spec: item.spec,
      unit: item.unit,
      quantityText: item.quantity_text,
      unitPriceText: item.unit_price_text,
      taxRateText: item.tax_rate_text,
      amountCents: item.amount_cents,
    })),
    events: eventRows.map((event) => ({
      id: event.id,
      action: event.action,
      actorName: event.actor_name,
      detail: parseJson<Record<string, unknown> | null>(event.detail_json, null),
      createdAt: event.created_at,
    })),
    suspects,
  };
}

export async function createUploadedInvoice(
  db: Database,
  input: {
    workspaceId: string;
    userId: string;
    actorName: string;
    storagePath: string;
    originalName: string;
    sha256: string;
    sizeBytes: number;
    mimeType: string;
    pageCount: number;
    source?: 'upload' | 'email';
    sourceMeta?: Record<string, unknown> | null;
  },
): Promise<{ invoiceId: string; fileId: string }> {
  const invoiceId = newId();
  const fileId = newId();
  const now = nowIso();

  await db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO invoices (id, workspace_id, project_id, file_id, recognition_status,
                             reimbursement_status, created_by, created_at, updated_at,
                             source, source_meta_json)
       VALUES (?, ?, NULL, NULL, 'pending', 'unreimbursed', ?, ?, ?, ?, ?)`,
      [
        invoiceId,
        input.workspaceId,
        input.userId,
        now,
        now,
        input.source ?? 'upload',
        input.sourceMeta ? JSON.stringify(input.sourceMeta) : null,
      ],
    );
    await tx.run(
      `INSERT INTO invoice_files (id, workspace_id, invoice_id, original_name, storage_path,
                                  sha256, size_bytes, page_count, mime_type, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        fileId,
        input.workspaceId,
        invoiceId,
        input.originalName,
        input.storagePath,
        input.sha256,
        input.sizeBytes,
        input.pageCount,
        input.mimeType,
        input.userId,
        now,
      ],
    );
    await tx.run('UPDATE invoices SET file_id = ? WHERE id = ?', [fileId, invoiceId]);
    await tx.run(
      `INSERT INTO invoice_events (id, workspace_id, invoice_id, actor_user_id, actor_name, action, detail_json, created_at)
       VALUES (?, ?, ?, ?, ?, 'uploaded', ?, ?)`,
      [
        newId(),
        input.workspaceId,
        invoiceId,
        input.userId,
        input.actorName,
        JSON.stringify({ originalName: input.originalName, sha256: input.sha256, pages: input.pageCount }),
        now,
      ],
    );
  });

  return { invoiceId, fileId };
}

const FIELD_COLUMNS: Array<{ key: string; column: keyof InvoiceRow }> = [
  { key: 'invoiceType', column: 'invoice_type' },
  { key: 'invoiceCode', column: 'invoice_code' },
  { key: 'invoiceNumber', column: 'invoice_number' },
  { key: 'issueDate', column: 'issue_date' },
  { key: 'buyerName', column: 'buyer_name' },
  { key: 'buyerTaxId', column: 'buyer_tax_id' },
  { key: 'sellerName', column: 'seller_name' },
  { key: 'sellerTaxId', column: 'seller_tax_id' },
  { key: 'amountExclTaxCents', column: 'amount_excl_tax_cents' },
  { key: 'taxCents', column: 'tax_cents' },
  { key: 'totalCents', column: 'total_cents' },
  { key: 'remark', column: 'remark' },
  { key: 'issuerName', column: 'issuer_name' },
];

export interface InvoicePatch {
  invoiceType?: string | null;
  invoiceCode?: string | null;
  invoiceNumber?: string | null;
  issueDate?: string | null;
  buyerName?: string | null;
  buyerTaxId?: string | null;
  sellerName?: string | null;
  sellerTaxId?: string | null;
  amountExclTaxCents?: number | null;
  taxCents?: number | null;
  totalCents?: number | null;
  remark?: string | null;
  issuerName?: string | null;
}

function textOrNull(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw badRequest(`${field} 必须是字符串`);
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) throw badRequest(`${field} 不能超过 ${max} 个字符`);
  return text;
}

function centsOrNull(value: unknown, field: string): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    throw badRequest(`${field} 必须是整数分`);
  }
  return parsed;
}

interface NormalizedPatch {
  values: Partial<Record<keyof InvoiceRow, string | number | null>>;
  manualKeys: string[];
}

function normalizePatch(current: InvoiceRow, patch: InvoicePatch): NormalizedPatch {
  const values: Partial<Record<keyof InvoiceRow, string | number | null>> = {};
  const manualKeys: string[] = [];

  const assign = (key: string, column: keyof InvoiceRow, next: string | number | null): void => {
    const previous = current[column];
    values[column] = next;
    if (next !== null && previous !== next) manualKeys.push(key);
  };

  if (patch.invoiceType !== undefined) {
    if (patch.invoiceType === null || patch.invoiceType === '') {
      values.invoice_type = null;
    } else if (!isInvoiceType(patch.invoiceType)) {
      throw badRequest('票种不合法');
    } else {
      assign('invoiceType', 'invoice_type', patch.invoiceType);
    }
  }
  if (patch.invoiceCode !== undefined) {
    const code = textOrNull(patch.invoiceCode, '发票代码', 40);
    assign('invoiceCode', 'invoice_code', code ? normalizeInvoiceCode(code) : null);
  }
  if (patch.invoiceNumber !== undefined) {
    const number = textOrNull(patch.invoiceNumber, '发票号码', 40);
    assign('invoiceNumber', 'invoice_number', number ? normalizeInvoiceNumber(number) : null);
  }
  if (patch.issueDate !== undefined) {
    const date = textOrNull(patch.issueDate, '开票日期', 20);
    if (date && !isValidDate(date)) throw badRequest('开票日期必须是 YYYY-MM-DD 格式的有效日期');
    assign('issueDate', 'issue_date', date);
  }
  if (patch.buyerName !== undefined) assign('buyerName', 'buyer_name', textOrNull(patch.buyerName, '购买方名称', 120));
  if (patch.buyerTaxId !== undefined) {
    const taxId = textOrNull(patch.buyerTaxId, '购买方税号', 40);
    assign('buyerTaxId', 'buyer_tax_id', taxId ? normalizeTaxId(taxId) : null);
  }
  if (patch.sellerName !== undefined) assign('sellerName', 'seller_name', textOrNull(patch.sellerName, '销售方名称', 120));
  if (patch.sellerTaxId !== undefined) {
    const taxId = textOrNull(patch.sellerTaxId, '销售方税号', 40);
    assign('sellerTaxId', 'seller_tax_id', taxId ? normalizeTaxId(taxId) : null);
  }
  if (patch.amountExclTaxCents !== undefined) {
    assign('amountExclTaxCents', 'amount_excl_tax_cents', centsOrNull(patch.amountExclTaxCents, '不含税金额'));
  }
  if (patch.taxCents !== undefined) assign('taxCents', 'tax_cents', centsOrNull(patch.taxCents, '税额'));
  if (patch.totalCents !== undefined) assign('totalCents', 'total_cents', centsOrNull(patch.totalCents, '价税合计'));
  if (patch.remark !== undefined) assign('remark', 'remark', textOrNull(patch.remark, '备注', 500));
  if (patch.issuerName !== undefined) assign('issuerName', 'issuer_name', textOrNull(patch.issuerName, '开票人', 40));

  return { values, manualKeys: [...new Set(manualKeys)] };
}

function mergeFieldSources(
  current: Record<string, string>,
  manualKeys: string[],
): Record<string, string> {
  const next = { ...current };
  for (const key of manualKeys) next[key] = 'manual';
  return next;
}

/** 手工编辑字段：记录为「人工」，并保留变更事件。 */
export async function updateInvoiceFields(
  db: Database,
  workspaceId: string,
  actor: { id: string; name: string },
  invoiceId: string,
  patch: InvoicePatch,
): Promise<InvoiceDetailDto> {
  const current = await getInvoiceRow(db, workspaceId, invoiceId);
  if (!current) throw notFound('发票不存在');
  if (current.recognition_status === 'recognizing') {
    throw conflict('发票正在识别中，请稍后再修改');
  }

  const { values, manualKeys } = normalizePatch(current, patch);
  const fieldSources = mergeFieldSources(parseJson(current.field_sources_json, {}), manualKeys);
  const manualFields = [
    ...new Set([...parseJson<string[]>(current.manual_fields_json, []), ...manualKeys]),
  ];

  const columns = Object.keys(values) as Array<keyof InvoiceRow>;
  const assignments = columns.map((column) => `${column} = ?`).join(', ');
  const dedupKey =
    current.recognition_status === 'confirmed'
      ? computeDedupKey({
          invoiceType: (values.invoice_type as string | null) ?? current.invoice_type,
          invoiceCode: (values.invoice_code as string | null) ?? current.invoice_code,
          invoiceNumber: (values.invoice_number as string | null) ?? current.invoice_number,
        })
      : current.dedup_key;

  try {
    await db.transaction(async (tx) => {
      await tx.run(
        `UPDATE invoices SET ${assignments ? `${assignments}, ` : ''}
                field_sources_json = ?, manual_fields_json = ?, dedup_key = ?, updated_at = ?
          WHERE workspace_id = ? AND id = ?`,
        [
          ...columns.map((column) => values[column] ?? null),
          JSON.stringify(fieldSources),
          JSON.stringify(manualFields),
          dedupKey,
          nowIso(),
          workspaceId,
          invoiceId,
        ],
      );
      await recordEvent(tx, {
        workspaceId,
        invoiceId,
        actorUserId: actor.id,
        actorName: actor.name,
        action: 'fields_updated',
        detail: { fields: manualKeys },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict('该发票号码与已确认发票重复，无法保存');
    }
    throw error;
  }

  const detail = await getInvoiceDetail(db, workspaceId, invoiceId);
  if (!detail) throw notFound('发票不存在');
  return detail;
}

function validateForConfirm(row: InvoiceRow): void {
  if (!row.invoice_type || !isInvoiceType(row.invoice_type)) {
    throw badRequest('请选择票种后再确认');
  }
  const numberCheck = checkInvoiceNumber(row.invoice_number);
  if (!numberCheck.ok) throw badRequest(numberCheck.message ?? '发票号码不合法');
  if (!row.issue_date || !isValidDate(row.issue_date)) throw badRequest('开票日期不合法');
  if (row.total_cents === null || row.total_cents === undefined) throw badRequest('价税合计不能为空');
}

/** 人工确认：写入字段、生成 dedup_key，并由唯一索引兜底并发重复入账。 */
export async function confirmInvoice(
  db: Database,
  workspaceId: string,
  actor: { id: string; name: string },
  invoiceId: string,
  patch: InvoicePatch,
): Promise<InvoiceDetailDto> {
  const current = await getInvoiceRow(db, workspaceId, invoiceId);
  if (!current) throw notFound('发票不存在');
  if (current.recognition_status === 'recognizing') {
    throw conflict('发票正在识别中，请稍后再确认');
  }

  const { values, manualKeys } = normalizePatch(current, patch);
  const merged: InvoiceRow = { ...current, ...values } as InvoiceRow;
  validateForConfirm(merged);

  const dedupKey = computeDedupKey({
    invoiceType: merged.invoice_type,
    invoiceCode: merged.invoice_code,
    invoiceNumber: merged.invoice_number,
  });
  if (!dedupKey) throw badRequest('发票号码缺失，无法查重确认');

  const duplicate = await findInvoiceByDedupKey(db, workspaceId, dedupKey, invoiceId);
  if (duplicate) {
    throw conflict('检测到重复发票：同一工作空间内已存在相同票号', {
      dedupKey,
      existingInvoiceId: duplicate.id,
      existingInvoiceNumber: duplicate.invoiceNumber,
      existingProjectId: duplicate.projectId,
    });
  }

  const fieldSources = mergeFieldSources(parseJson(current.field_sources_json, {}), manualKeys);
  const manualFields = [
    ...new Set([...parseJson<string[]>(current.manual_fields_json, []), ...manualKeys]),
  ];
  const columns = Object.keys(values) as Array<keyof InvoiceRow>;
  const assignments = columns.map((column) => `${column} = ?`).join(', ');
  const now = nowIso();

  try {
    await db.transaction(async (tx) => {
      await tx.run(
        `UPDATE invoices SET ${assignments ? `${assignments}, ` : ''}
                field_sources_json = ?, manual_fields_json = ?, dedup_key = ?,
                recognition_status = 'confirmed', confirmed_at = ?, confirmed_by = ?, updated_at = ?
          WHERE workspace_id = ? AND id = ?`,
        [
          ...columns.map((column) => values[column] ?? null),
          JSON.stringify(fieldSources),
          JSON.stringify(manualFields),
          dedupKey,
          now,
          actor.id,
          now,
          workspaceId,
          invoiceId,
        ],
      );
      await recordEvent(tx, {
        workspaceId,
        invoiceId,
        actorUserId: actor.id,
        actorName: actor.name,
        action: current.recognition_status === 'confirmed' ? 'reconfirmed' : 'confirmed',
        detail: {
          dedupKey,
          invoiceNumber: merged.invoice_number,
          totalCents: merged.total_cents,
          previousStatus: current.recognition_status,
        },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict('检测到重复发票：同一工作空间内已存在相同票号', { dedupKey });
    }
    throw error;
  }

  const detail = await getInvoiceDetail(db, workspaceId, invoiceId);
  if (!detail) throw notFound('发票不存在');
  return detail;
}

export async function assignProject(
  db: Database,
  workspaceId: string,
  actor: { id: string; name: string },
  invoiceIds: string[],
  projectId: string | null,
): Promise<number> {
  if (!invoiceIds.length) throw badRequest('请选择至少一张发票');
  if (invoiceIds.length > 200) throw badRequest('单次最多处理 200 张发票');
  if (projectId) {
    await assertAssignableProject(db, workspaceId, projectId);
  }
  let changed = 0;
  await db.transaction(async (tx) => {
    for (const invoiceId of invoiceIds) {
      const row = await tx.get<{ project_id: string | null }>(
        'SELECT project_id FROM invoices WHERE workspace_id = ? AND id = ?',
        [workspaceId, invoiceId],
      );
      if (!row) continue;
      if (projectId !== row.project_id) {
        const batch = await tx.get<{ status: string }>(
          `SELECT b.status FROM reimbursement_batch_invoices bi
             JOIN reimbursement_batches b ON b.id = bi.batch_id
            WHERE bi.workspace_id = ? AND bi.invoice_id = ? LIMIT 1`,
          [workspaceId, invoiceId],
        );
        if (batch) throw conflict('发票已加入报销批次，不能变更项目');
      }
      await tx.run('UPDATE invoices SET project_id = ?, updated_at = ? WHERE workspace_id = ? AND id = ?', [
        projectId,
        nowIso(),
        workspaceId,
        invoiceId,
      ]);
      await recordEvent(tx, {
        workspaceId,
        invoiceId,
        actorUserId: actor.id,
        actorName: actor.name,
        action: projectId ? 'project_assigned' : 'project_cleared',
        detail: { from: row.project_id, to: projectId },
      });
      changed += 1;
    }
  });
  return changed;
}

export async function updateReimbursement(
  db: Database,
  workspaceId: string,
  actor: { id: string; name: string },
  invoiceId: string,
  input: ReimbursementInput,
): Promise<InvoiceDetailDto> {
  const current = await getInvoiceRow(db, workspaceId, invoiceId);
  if (!current) throw notFound('发票不存在');
  if (current.recognition_status !== 'confirmed') {
    throw badRequest('发票确认后才能登记报销');
  }
  const draftBatch = await db.get<{ id: string }>(
    `SELECT b.id FROM reimbursement_batch_invoices bi
       JOIN reimbursement_batches b ON b.id = bi.batch_id
      WHERE bi.workspace_id = ? AND bi.invoice_id = ? AND b.status = 'draft'
      LIMIT 1`,
    [workspaceId, invoiceId],
  );
  if (draftBatch) {
    throw conflict('发票在报销草稿批次中，请先在批次中登记或移除');
  }
  if (input.status !== undefined && !isReimbursementStatus(input.status)) {
    throw badRequest('报销状态不合法');
  }

  const next = applyReimbursementTransition(
    {
      status: current.reimbursement_status,
      reimbursedAmountCents: current.reimbursed_amount_cents,
      reimbursementDate: current.reimbursement_date,
      arrivalDate: current.arrival_date,
      arrivedAmountCents: current.arrived_amount_cents,
    },
    input,
    current.total_cents,
  );

  const unchanged =
    next.status === current.reimbursement_status &&
    next.reimbursedAmountCents === current.reimbursed_amount_cents &&
    next.reimbursementDate === current.reimbursement_date &&
    next.arrivalDate === current.arrival_date &&
    next.arrivedAmountCents === current.arrived_amount_cents;
  if (unchanged) {
    const detail = await getInvoiceDetail(db, workspaceId, invoiceId);
    if (!detail) throw notFound('发票不存在');
    return detail;
  }

  await db.transaction(async (tx) => {
    await tx.run(
      `UPDATE invoices SET reimbursement_status = ?, reimbursed_amount_cents = ?, reimbursement_date = ?,
              arrival_date = ?, arrived_amount_cents = ?, updated_at = ?
        WHERE workspace_id = ? AND id = ?`,
      [
        next.status,
        next.reimbursedAmountCents,
        next.reimbursementDate,
        next.arrivalDate,
        next.arrivedAmountCents,
        nowIso(),
        workspaceId,
        invoiceId,
      ],
    );
    await recordEvent(tx, {
      workspaceId,
      invoiceId,
      actorUserId: actor.id,
      actorName: actor.name,
      action: 'reimbursement_updated',
      detail: {
        from: {
          status: current.reimbursement_status,
          reimbursedAmountCents: current.reimbursed_amount_cents,
          reimbursementDate: current.reimbursement_date,
          arrivalDate: current.arrival_date,
          arrivedAmountCents: current.arrived_amount_cents,
        },
        to: {
          status: next.status,
          reimbursedAmountCents: next.reimbursedAmountCents,
          reimbursementDate: next.reimbursementDate,
          arrivalDate: next.arrivalDate,
          arrivedAmountCents: next.arrivedAmountCents,
        },
      },
    });
  });

  const detail = await getInvoiceDetail(db, workspaceId, invoiceId);
  if (!detail) throw notFound('发票不存在');
  return detail;
}

export async function deleteInvoice(
  db: Database,
  workspaceId: string,
  invoiceId: string,
): Promise<{ storagePath: string | null }> {
  const batch = await db.get<{ status: string }>(
    `SELECT b.status FROM reimbursement_batch_invoices bi
       JOIN reimbursement_batches b ON b.id = bi.batch_id
      WHERE bi.workspace_id = ? AND bi.invoice_id = ? LIMIT 1`,
    [workspaceId, invoiceId],
  );
  if (batch) {
    throw conflict(
      batch.status === 'draft'
        ? '发票在报销草稿批次中，请先从批次移除后再删除'
        : '发票已登记报销批次，不能删除',
    );
  }
  const row = await db.get<{ storage_path: string }>(
    'SELECT storage_path FROM invoice_files WHERE workspace_id = ? AND invoice_id = ?',
    [workspaceId, invoiceId],
  );
  const deleted = await db.run('DELETE FROM invoices WHERE workspace_id = ? AND id = ?', [
    workspaceId,
    invoiceId,
  ]);
  if (deleted.changes === 0) throw notFound('发票不存在');
  await db.run('DELETE FROM invoice_files WHERE workspace_id = ? AND invoice_id = ?', [
    workspaceId,
    invoiceId,
  ]);
  return { storagePath: row?.storage_path ?? null };
}

/** 识别成功后写入字段；人工确认过的字段保持不变，并记录冲突供人工复核。 */
export async function applyRecognitionSuccess(
  db: Database,
  workspaceId: string,
  invoiceId: string,
  parsed: ParsedInvoice,
  meta: {
    textChars: number;
    pageCount: number;
    startedAt: string;
    source?: RecognitionSource;
    fieldSources?: Record<string, string>;
  },
): Promise<void> {
  const current = await getInvoiceRow(db, workspaceId, invoiceId);
  if (!current) throw notFound('发票不存在');

  const manualFields = parseJson<string[]>(current.manual_fields_json, []);
  const manualSet = new Set(manualFields);
  const fieldSources = parseJson<Record<string, string>>(current.field_sources_json, {});
  const conflicts = { ...parseJson<Record<string, string[]>>(current.field_conflicts_json, {}), ...parsed.conflicts };

  const parsedValues: Record<string, string | number | null> = {
    invoiceType: parsed.invoiceType === 'unknown' ? null : parsed.invoiceType,
    invoiceCode: parsed.invoiceCode,
    invoiceNumber: parsed.invoiceNumber,
    issueDate: parsed.issueDate,
    buyerName: parsed.buyerName,
    buyerTaxId: parsed.buyerTaxId,
    sellerName: parsed.sellerName,
    sellerTaxId: parsed.sellerTaxId,
    amountExclTaxCents: parsed.amountExclTaxCents,
    taxCents: parsed.taxCents,
    totalCents: parsed.totalCents,
    remark: parsed.remark,
    issuerName: parsed.issuerName,
  };

  const updates: Partial<Record<keyof InvoiceRow, string | number | null>> = {};
  for (const { key, column } of FIELD_COLUMNS) {
    if (manualSet.has(key)) continue;
    const next = parsedValues[key] ?? null;
    const previous = current[column];
    if (next !== null && previous !== null && String(previous) !== String(next)) {
      const existing = conflicts[key] ?? [];
      conflicts[key] = [...new Set([...existing, String(previous), String(next)])];
    }
    updates[column] = next;
    if (next !== null) fieldSources[key] = meta.fieldSources?.[key] ?? meta.source ?? 'text_layer';
    else delete fieldSources[key];
  }

  const columns = Object.keys(updates) as Array<keyof InvoiceRow>;
  const assignments = columns.map((column) => `${column} = ?`).join(', ');
  const setClause = assignments ? `${assignments}, ` : '';
  const now = nowIso();

  await db.transaction(async (tx) => {
    await tx.run(
      `UPDATE invoices SET ${setClause}field_sources_json = ?, field_conflicts_json = ?,
              recognition_status = 'needs_review', recognition_source = ?,
              recognition_error_code = NULL, recognition_error = NULL, updated_at = ?
        WHERE workspace_id = ? AND id = ?`,
      [
        ...columns.map((column) => updates[column] ?? null),
        JSON.stringify(fieldSources),
        JSON.stringify(conflicts),
        meta.source ?? 'text_layer',
        now,
        workspaceId,
        invoiceId,
      ],
    );

    await tx.run('DELETE FROM invoice_items WHERE invoice_id = ?', [invoiceId]);
    for (const [index, item] of parsed.items.entries()) {
      await tx.run(
        `INSERT INTO invoice_items (id, invoice_id, workspace_id, line_no, name, spec, unit,
                                    quantity_text, unit_price_text, tax_rate_text, amount_cents, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newId(),
          invoiceId,
          workspaceId,
          index + 1,
          item.name,
          item.spec,
          item.unit,
          item.quantityText,
          item.unitPriceText,
          item.taxRateText,
          item.amountCents,
          now,
        ],
      );
    }

    await tx.run(
      `INSERT INTO recognition_runs (id, workspace_id, invoice_id, trigger, source, status,
                                     text_chars, page_count, started_at, finished_at)
       VALUES (?, ?, ?, 'upload', ?, 'succeeded', ?, ?, ?, ?)`,
      [newId(), workspaceId, invoiceId, meta.source ?? 'text_layer', meta.textChars, meta.pageCount, meta.startedAt, now],
    );

    await recordEvent(tx, {
      workspaceId,
      invoiceId,
      actorUserId: null,
      actorName: '系统',
      action: 'recognized',
      detail: { source: meta.source ?? 'text_layer', textChars: meta.textChars, missing: parsed.missing },
    });
  });
}

export async function markRecognitionFailure(
  db: Database,
  workspaceId: string,
  invoiceId: string,
  failure: { code: string; message: string; source: RecognitionSource; textChars: number; pageCount: number; startedAt: string; trigger?: string },
): Promise<void> {
  const now = nowIso();
  await db.transaction(async (tx) => {
    await tx.run(
      `UPDATE invoices SET recognition_status = 'failed', recognition_source = ?,
              recognition_error_code = ?, recognition_error = ?, updated_at = ?
        WHERE workspace_id = ? AND id = ?`,
      [failure.source, failure.code, failure.message, now, workspaceId, invoiceId],
    );
    await tx.run(
      `INSERT INTO recognition_runs (id, workspace_id, invoice_id, trigger, source, status,
                                     text_chars, page_count, error_code, error_message, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, 'failed', ?, ?, ?, ?, ?, ?)`,
      [
        newId(),
        workspaceId,
        invoiceId,
        failure.trigger ?? 'upload',
        failure.source,
        failure.textChars,
        failure.pageCount,
        failure.code,
        failure.message,
        failure.startedAt,
        now,
      ],
    );
    await recordEvent(tx, {
      workspaceId,
      invoiceId,
      actorUserId: null,
      actorName: '系统',
      action: 'recognition_failed',
      detail: { code: failure.code, message: failure.message },
    });
  });
}

export async function markRecognitionRunning(
  db: Database,
  workspaceId: string,
  invoiceId: string,
): Promise<void> {
  await db.run(
    "UPDATE invoices SET recognition_status = 'recognizing', recognition_error_code = NULL, recognition_error = NULL, updated_at = ? WHERE workspace_id = ? AND id = ?",
    [nowIso(), workspaceId, invoiceId],
  );
}

export async function resetRecognition(
  db: Database,
  workspaceId: string,
  invoiceId: string,
  actor: { id: string; name: string },
): Promise<void> {
  const row = await getInvoiceRow(db, workspaceId, invoiceId);
  if (!row) throw notFound('发票不存在');
  if (row.recognition_status === 'confirmed') throw badRequest('已确认发票不能重新识别');
  if (row.recognition_status === 'recognizing') throw conflict('发票正在识别中');
  await db.run(
    "UPDATE invoices SET recognition_status = 'pending', recognition_error_code = NULL, recognition_error = NULL, updated_at = ? WHERE workspace_id = ? AND id = ?",
    [nowIso(), workspaceId, invoiceId],
  );
  await recordEvent(db, {
    workspaceId,
    invoiceId,
    actorUserId: actor.id,
    actorName: actor.name,
    action: 'recognition_retried',
    detail: { previousStatus: row.recognition_status },
  });
}

export function invoiceCsvRows(items: InvoiceDto[]): string[][] {
  return items.map((item) => [
    item.projectName ?? '收件箱',
    item.invoiceTypeLabel,
    item.invoiceCode ?? '',
    item.invoiceNumber ?? '',
    item.issueDate ?? '',
    item.sellerName ?? '',
    item.sellerTaxId ?? '',
    item.buyerName ?? '',
    item.buyerTaxId ?? '',
    item.amountExclTaxCents === null ? '' : formatCents(item.amountExclTaxCents),
    item.taxCents === null ? '' : formatCents(item.taxCents),
    item.totalCents === null ? '' : formatCents(item.totalCents),
    item.reimbursementStatusLabel,
    item.reimbursementDate ?? '',
    item.reimbursedAmountCents === null ? '' : formatCents(item.reimbursedAmountCents),
    item.arrivalDate ?? '',
    item.arrivedAmountCents === null ? '' : formatCents(item.arrivedAmountCents),
    item.recognitionStatusLabel,
    item.file?.originalName ?? '',
    item.createdAt,
  ]);
}

export const INVOICE_CSV_HEADERS = [
  '项目',
  '票种',
  '发票代码',
  '发票号码',
  '开票日期',
  '销售方名称',
  '销售方税号',
  '购买方名称',
  '购买方税号',
  '不含税金额',
  '税额',
  '价税合计',
  '报销状态',
  '报销日期',
  '报销金额',
  '到账日期',
  '实际到账金额',
  '识别状态',
  '原始文件名',
  '上传时间',
];
