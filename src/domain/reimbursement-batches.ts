import type { Database } from '../db/index.ts';
import { isUniqueViolation } from '../db/index.ts';
import { badRequest, conflict, notFound } from './errors.ts';
import {
  INVOICE_CSV_HEADERS,
  getInvoiceRowsByIds,
  invoiceCsvRows,
  invoiceRowToDto,
  recordEvent,
  type InvoiceDto,
  type InvoiceJoinedRow,
} from './invoices.ts';
import { isValidDate, newId, nowIso, todayIso } from '../util/time.ts';

export const REIMBURSEMENT_BATCH_STATUSES = ['draft', 'registered'] as const;
export type ReimbursementBatchStatus = (typeof REIMBURSEMENT_BATCH_STATUSES)[number];

export const REIMBURSEMENT_BATCH_STATUS_LABELS: Record<ReimbursementBatchStatus, string> = {
  draft: '草稿',
  registered: '已登记',
};

export interface ReimbursementBatchRow {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  status: ReimbursementBatchStatus;
  reimbursement_date: string | null;
  registered_at: string | null;
  registered_by: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  project_name?: string;
}

export interface ReimbursementBatchEventDto {
  id: string;
  action: string;
  actorName: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

export interface ReimbursementBatchInvoiceDto {
  invoiceId: string;
  amountCents: number;
  addedBy: string | null;
  addedAt: string;
  invoice: InvoiceDto;
  registeredCents: number;
  pendingArrivalCents: number;
  arrivedCents: number;
}

export interface ReimbursementBatchSummary {
  invoiceCount: number;
  faceTotalCents: number;
  plannedTotalCents: number;
  registeredCents: number;
  pendingArrivalCents: number;
  arrivedCents: number;
}

export interface ReimbursementBatchDto {
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  status: ReimbursementBatchStatus;
  statusLabel: string;
  reimbursementDate: string | null;
  registeredAt: string | null;
  registeredBy: string | null;
  createdAt: string;
  updatedAt: string;
  summary: ReimbursementBatchSummary;
  invoices: ReimbursementBatchInvoiceDto[];
  events: ReimbursementBatchEventDto[];
}

export interface ReimbursementBatchListItem extends Omit<ReimbursementBatchDto, 'invoices' | 'events'> {}

export interface BatchValidationError {
  invoiceId: string;
  invoiceNumber: string | null;
  reason: string;
}

interface BatchInvoiceRow {
  invoice_id: string;
  amount_cents: number;
  added_by: string | null;
  added_at: string;
}

interface BatchEventRow {
  id: string;
  action: string;
  actor_name: string | null;
  detail_json: string | null;
  created_at: string;
}

interface BatchListRow {
  id: string;
  project_id: string;
  project_name: string;
  name: string;
  status: ReimbursementBatchStatus;
  reimbursement_date: string | null;
  registered_at: string | null;
  registered_by: string | null;
  created_at: string;
  updated_at: string;
  invoice_count: number | string | null;
  face_total_cents: number | string | null;
  planned_total_cents: number | string | null;
  registered_cents: number | string | null;
  pending_cents: number | string | null;
  arrived_cents: number | string | null;
}

const BATCH_SELECT = `
  SELECT b.*, p.name AS project_name
    FROM reimbursement_batches b
    JOIN projects p ON p.id = b.project_id AND p.workspace_id = b.workspace_id
`;

const BATCH_LIST_SELECT = `
  SELECT b.id, b.project_id, b.name, b.status, b.reimbursement_date, b.registered_at,
         b.registered_by, b.created_at, b.updated_at, p.name AS project_name,
         COUNT(bi.invoice_id) AS invoice_count,
         COALESCE(SUM(i.total_cents), 0) AS face_total_cents,
         COALESCE(SUM(bi.amount_cents), 0) AS planned_total_cents,
         COALESCE(SUM(CASE WHEN i.reimbursement_status IN ('reimbursed', 'received')
                           THEN i.reimbursed_amount_cents ELSE 0 END), 0) AS registered_cents,
         COALESCE(SUM(CASE WHEN i.reimbursement_status = 'reimbursed'
                           THEN i.reimbursed_amount_cents ELSE 0 END), 0) AS pending_cents,
         COALESCE(SUM(CASE WHEN i.reimbursement_status = 'received'
                           THEN i.arrived_amount_cents ELSE 0 END), 0) AS arrived_cents
    FROM reimbursement_batches b
    JOIN projects p ON p.id = b.project_id AND p.workspace_id = b.workspace_id
    LEFT JOIN reimbursement_batch_invoices bi
           ON bi.batch_id = b.id AND bi.workspace_id = b.workspace_id
    LEFT JOIN invoices i
           ON i.id = bi.invoice_id AND i.workspace_id = b.workspace_id
`;

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function numberOf(value: number | string | null | undefined): number {
  return Number(value ?? 0);
}

function defaultAmount(totalCents: number | null): number {
  return totalCents === null || totalCents === undefined ? 0 : Math.max(0, totalCents);
}

export function batchStatusLabel(status: ReimbursementBatchStatus): string {
  return REIMBURSEMENT_BATCH_STATUS_LABELS[status] ?? status;
}

function normalizeName(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('批次名称必须是字符串');
  const name = value.trim();
  if (!name) throw badRequest('批次名称不能为空');
  if (name.length > 80) throw badRequest('批次名称不能超过 80 个字符');
  return name;
}

function normalizeInvoiceIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw badRequest('invoiceIds 必须是数组');
  const ids = [
    ...new Set(
      value
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];
  if (!ids.length) throw badRequest('请选择至少一张发票');
  if (ids.length > 200) throw badRequest('单次最多处理 200 张发票');
  return ids;
}

function amountFromInput(value: unknown, field = '金额'): number {
  if (value === undefined || value === null || value === '') {
    throw badRequest(`${field}不能为空`);
  }
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw badRequest(`${field}必须是非负整数分`);
  }
  return parsed;
}

function invoiceAmounts(invoice: InvoiceDto): {
  registeredCents: number;
  pendingArrivalCents: number;
  arrivedCents: number;
} {
  const registered =
    invoice.reimbursementStatus === 'reimbursed' || invoice.reimbursementStatus === 'received'
      ? (invoice.reimbursedAmountCents ?? 0)
      : 0;
  const pending = invoice.reimbursementStatus === 'reimbursed' ? (invoice.reimbursedAmountCents ?? 0) : 0;
  const arrived = invoice.reimbursementStatus === 'received' ? (invoice.arrivedAmountCents ?? 0) : 0;
  return { registeredCents: registered, pendingArrivalCents: pending, arrivedCents: arrived };
}

function summarize(
  members: Array<{ amountCents: number; invoice: InvoiceDto }>,
): ReimbursementBatchSummary {
  return members.reduce<ReimbursementBatchSummary>(
    (summary, member) => {
      const amounts = invoiceAmounts(member.invoice);
      summary.invoiceCount += 1;
      summary.faceTotalCents += member.invoice.totalCents ?? 0;
      summary.plannedTotalCents += member.amountCents;
      summary.registeredCents += amounts.registeredCents;
      summary.pendingArrivalCents += amounts.pendingArrivalCents;
      summary.arrivedCents += amounts.arrivedCents;
      return summary;
    },
    {
      invoiceCount: 0,
      faceTotalCents: 0,
      plannedTotalCents: 0,
      registeredCents: 0,
      pendingArrivalCents: 0,
      arrivedCents: 0,
    },
  );
}

async function getBatchRow(
  db: Database,
  workspaceId: string,
  batchId: string,
): Promise<ReimbursementBatchRow | undefined> {
  return db.get<ReimbursementBatchRow>(`${BATCH_SELECT} WHERE b.workspace_id = ? AND b.id = ?`, [
    workspaceId,
    batchId,
  ]);
}

async function lockBatchRow(
  db: Database,
  workspaceId: string,
  batchId: string,
): Promise<ReimbursementBatchRow | undefined> {
  const suffix = db.dialect === 'postgres' ? ' FOR UPDATE' : '';
  return db.get<ReimbursementBatchRow>(
    `${BATCH_SELECT} WHERE b.workspace_id = ? AND b.id = ?${suffix}`,
    [workspaceId, batchId],
  );
}

async function getBatchMembers(
  db: Database,
  workspaceId: string,
  batchId: string,
): Promise<BatchInvoiceRow[]> {
  return db.all<BatchInvoiceRow>(
    `SELECT invoice_id, amount_cents, added_by, added_at
       FROM reimbursement_batch_invoices
      WHERE workspace_id = ? AND batch_id = ?
      ORDER BY added_at ASC, invoice_id ASC`,
    [workspaceId, batchId],
  );
}

async function getBatchEvents(
  db: Database,
  workspaceId: string,
  batchId: string,
): Promise<ReimbursementBatchEventDto[]> {
  const rows = await db.all<BatchEventRow>(
    `SELECT id, action, actor_name, detail_json, created_at
       FROM reimbursement_batch_events
      WHERE workspace_id = ? AND batch_id = ?
      ORDER BY created_at ASC, id ASC`,
    [workspaceId, batchId],
  );
  return rows.map((row) => ({
    id: row.id,
    action: row.action,
    actorName: row.actor_name,
    detail: parseJson<Record<string, unknown> | null>(row.detail_json, null),
    createdAt: row.created_at,
  }));
}

async function recordBatchEvent(
  db: Database,
  input: {
    workspaceId: string;
    batchId: string;
    actorUserId: string | null;
    actorName: string | null;
    action: string;
    detail?: Record<string, unknown> | null;
  },
): Promise<void> {
  await db.run(
    `INSERT INTO reimbursement_batch_events
       (id, workspace_id, batch_id, actor_user_id, actor_name, action, detail_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId(),
      input.workspaceId,
      input.batchId,
      input.actorUserId,
      input.actorName,
      input.action,
      input.detail ? JSON.stringify(input.detail) : null,
      nowIso(),
    ],
  );
}

async function membersWithInvoices(
  db: Database,
  workspaceId: string,
  batchId: string,
): Promise<Array<{ member: BatchInvoiceRow; row: InvoiceJoinedRow; invoice: InvoiceDto }>> {
  const members = await getBatchMembers(db, workspaceId, batchId);
  const rows = await getInvoiceRowsByIds(
    db,
    workspaceId,
    members.map((member) => member.invoice_id),
  );
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const result = [];
  for (const member of members) {
    const row = rowById.get(member.invoice_id);
    if (!row) continue;
    result.push({ member, row, invoice: invoiceRowToDto(row) });
  }
  return result;
}

async function toBatchDto(
  db: Database,
  workspaceId: string,
  row: ReimbursementBatchRow,
): Promise<ReimbursementBatchDto> {
  const members = await membersWithInvoices(db, workspaceId, row.id);
  const invoices = members.map(({ member, invoice }) => ({
    invoiceId: member.invoice_id,
    amountCents: Number(member.amount_cents),
    addedBy: member.added_by,
    addedAt: member.added_at,
    invoice,
    ...invoiceAmounts(invoice),
  }));
  const events = await getBatchEvents(db, workspaceId, row.id);
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name ?? '',
    name: row.name,
    status: row.status,
    statusLabel: batchStatusLabel(row.status),
    reimbursementDate: row.reimbursement_date,
    registeredAt: row.registered_at,
    registeredBy: row.registered_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    summary: summarize(members.map(({ member, invoice }) => ({
      amountCents: Number(member.amount_cents),
      invoice,
    }))),
    invoices,
    events,
  };
}

export async function getReimbursementBatch(
  db: Database,
  workspaceId: string,
  batchId: string,
): Promise<ReimbursementBatchDto | null> {
  const row = await getBatchRow(db, workspaceId, batchId);
  return row ? toBatchDto(db, workspaceId, row) : null;
}

export async function listReimbursementBatches(
  db: Database,
  workspaceId: string,
  filters: { projectId?: string | null; status?: string | null } = {},
): Promise<{ items: ReimbursementBatchListItem[]; total: number }> {
  const clauses = ['b.workspace_id = ?'];
  const params: Array<string | number> = [workspaceId];
  if (filters.projectId) {
    clauses.push('b.project_id = ?');
    params.push(filters.projectId);
  }
  if (filters.status) {
    if (!(REIMBURSEMENT_BATCH_STATUSES as readonly string[]).includes(filters.status)) {
      throw badRequest('批次状态不合法');
    }
    clauses.push('b.status = ?');
    params.push(filters.status);
  }
  const clause = clauses.join(' AND ');
  const rows = await db.all<BatchListRow>(
    `${BATCH_LIST_SELECT}
      WHERE ${clause}
      GROUP BY b.id, b.project_id, b.name, b.status, b.reimbursement_date, b.registered_at,
               b.registered_by, b.created_at, b.updated_at, p.name
      ORDER BY b.created_at DESC, b.id DESC
      LIMIT 200`,
    params,
  );
  const count = await db.get<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM reimbursement_batches b WHERE ${clause}`,
    params,
  );
  return {
    items: rows.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      projectName: row.project_name,
      name: row.name,
      status: row.status,
      statusLabel: batchStatusLabel(row.status),
      reimbursementDate: row.reimbursement_date,
      registeredAt: row.registered_at,
      registeredBy: row.registered_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      summary: {
        invoiceCount: numberOf(row.invoice_count),
        faceTotalCents: numberOf(row.face_total_cents),
        plannedTotalCents: numberOf(row.planned_total_cents),
        registeredCents: numberOf(row.registered_cents),
        pendingArrivalCents: numberOf(row.pending_cents),
        arrivedCents: numberOf(row.arrived_cents),
      },
    })),
    total: numberOf(count?.total),
  };
}

function validateEligibleInvoices(
  rows: InvoiceJoinedRow[],
  invoiceIds: string[],
  projectId: string,
  occupied: Set<string>,
  options: { requireUnreimbursed?: boolean } = {},
): BatchValidationError[] {
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const errors: BatchValidationError[] = [];
  for (const id of invoiceIds) {
    const row = rowById.get(id);
    if (!row) {
      errors.push({ invoiceId: id, invoiceNumber: null, reason: '发票不存在或不属于当前工作空间' });
      continue;
    }
    if (row.project_id !== projectId) {
      errors.push({
        invoiceId: id,
        invoiceNumber: row.invoice_number,
        reason: '发票不属于该批次的项目',
      });
      continue;
    }
    if (row.recognition_status !== 'confirmed') {
      errors.push({
        invoiceId: id,
        invoiceNumber: row.invoice_number,
        reason: '发票尚未确认',
      });
      continue;
    }
    if (options.requireUnreimbursed !== false && row.reimbursement_status !== 'unreimbursed') {
      errors.push({
        invoiceId: id,
        invoiceNumber: row.invoice_number,
        reason: '发票已登记报销',
      });
      continue;
    }
    if (occupied.has(id)) {
      errors.push({
        invoiceId: id,
        invoiceNumber: row.invoice_number,
        reason: '发票已加入其他报销批次',
      });
    }
  }
  return errors;
}

async function occupiedInvoiceIds(
  db: Database,
  workspaceId: string,
  invoiceIds: string[],
): Promise<Set<string>> {
  if (!invoiceIds.length) return new Set();
  const placeholders = invoiceIds.map(() => '?').join(',');
  const rows = await db.all<{ invoice_id: string }>(
    `SELECT invoice_id FROM reimbursement_batch_invoices
      WHERE workspace_id = ? AND invoice_id IN (${placeholders})`,
    [workspaceId, ...invoiceIds],
  );
  return new Set(rows.map((row) => row.invoice_id));
}

export async function createReimbursementBatch(
  db: Database,
  workspaceId: string,
  actor: { id: string; name: string },
  input: { projectId?: unknown; invoiceIds?: unknown; name?: unknown },
): Promise<ReimbursementBatchDto> {
  const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
  if (!projectId) throw badRequest('请选择项目');
  const invoiceIds = normalizeInvoiceIds(input.invoiceIds);

  let batchId = '';
  try {
    await db.transaction(async (tx) => {
      const project = await tx.get<{ id: string; name: string }>(
        'SELECT id, name FROM projects WHERE workspace_id = ? AND id = ?',
        [workspaceId, projectId],
      );
      if (!project) throw badRequest('项目不存在或不属于当前工作空间');

      const name =
        input.name === undefined || input.name === null
          ? `${project.name} 报销批次 ${todayIso()}`.slice(0, 80)
          : normalizeName(input.name);
      const rows = await getInvoiceRowsByIds(tx, workspaceId, invoiceIds);
      const occupied = await occupiedInvoiceIds(tx, workspaceId, invoiceIds);
      const errors = validateEligibleInvoices(rows, invoiceIds, projectId, occupied);
      if (errors.length) {
        throw badRequest('部分发票不符合创建报销批次的条件', { invoices: errors });
      }

      batchId = newId();
      const now = nowIso();
      await tx.run(
        `INSERT INTO reimbursement_batches
           (id, workspace_id, project_id, name, status, reimbursement_date,
            registered_at, registered_by, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'draft', NULL, NULL, NULL, ?, ?, ?)`,
        [batchId, workspaceId, projectId, name, actor.id, now, now],
      );
      const rowById = new Map(rows.map((row) => [row.id, row]));
      for (const invoiceId of invoiceIds) {
        const row = rowById.get(invoiceId)!;
        await tx.run(
          `INSERT INTO reimbursement_batch_invoices
             (batch_id, invoice_id, workspace_id, amount_cents, added_by, added_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [batchId, invoiceId, workspaceId, defaultAmount(row.total_cents), actor.id, now],
        );
      }
      await recordBatchEvent(tx, {
        workspaceId,
        batchId,
        actorUserId: actor.id,
        actorName: actor.name,
        action: 'created',
        detail: { projectId, invoiceIds, name },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict('发票已被其他报销批次占用，请刷新后重试');
    }
    throw error;
  }

  const detail = await getReimbursementBatch(db, workspaceId, batchId);
  if (!detail) throw notFound('批次不存在');
  return detail;
}

export async function updateReimbursementBatch(
  db: Database,
  workspaceId: string,
  actor: { id: string; name: string },
  batchId: string,
  input: { name?: unknown },
): Promise<ReimbursementBatchDto> {
  await db.transaction(async (tx) => {
    const batch = await lockBatchRow(tx, workspaceId, batchId);
    if (!batch) throw notFound('报销批次不存在');
    if (batch.status !== 'draft') throw conflict('已登记批次不能修改');
    if (input.name === undefined) return;
    const name = normalizeName(input.name);
    if (name === batch.name) return;
    await tx.run(
      'UPDATE reimbursement_batches SET name = ?, updated_at = ? WHERE workspace_id = ? AND id = ?',
      [name, nowIso(), workspaceId, batchId],
    );
    await recordBatchEvent(tx, {
      workspaceId,
      batchId,
      actorUserId: actor.id,
      actorName: actor.name,
      action: 'renamed',
      detail: { from: batch.name, to: name },
    });
  });
  const detail = await getReimbursementBatch(db, workspaceId, batchId);
  if (!detail) throw notFound('报销批次不存在');
  return detail;
}

export async function addInvoicesToReimbursementBatch(
  db: Database,
  workspaceId: string,
  actor: { id: string; name: string },
  batchId: string,
  input: { invoiceIds?: unknown },
): Promise<ReimbursementBatchDto> {
  const invoiceIds = normalizeInvoiceIds(input.invoiceIds);
  try {
    await db.transaction(async (tx) => {
      const batch = await lockBatchRow(tx, workspaceId, batchId);
      if (!batch) throw notFound('报销批次不存在');
      if (batch.status !== 'draft') throw conflict('已登记批次不能加入发票');

      const rows = await getInvoiceRowsByIds(tx, workspaceId, invoiceIds);
      const occupied = await occupiedInvoiceIds(tx, workspaceId, invoiceIds);
      const errors = validateEligibleInvoices(rows, invoiceIds, batch.project_id, occupied);
      if (errors.length) {
        throw badRequest('部分发票不符合加入批次的条件', { invoices: errors });
      }
      const now = nowIso();
      const rowById = new Map(rows.map((row) => [row.id, row]));
      for (const invoiceId of invoiceIds) {
        const row = rowById.get(invoiceId)!;
        await tx.run(
          `INSERT INTO reimbursement_batch_invoices
             (batch_id, invoice_id, workspace_id, amount_cents, added_by, added_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [batchId, invoiceId, workspaceId, defaultAmount(row.total_cents), actor.id, now],
        );
      }
      await recordBatchEvent(tx, {
        workspaceId,
        batchId,
        actorUserId: actor.id,
        actorName: actor.name,
        action: 'invoice_added',
        detail: { invoiceIds },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict('发票已被其他报销批次占用，请刷新后重试');
    }
    throw error;
  }
  const detail = await getReimbursementBatch(db, workspaceId, batchId);
  if (!detail) throw notFound('报销批次不存在');
  return detail;
}

export async function removeInvoiceFromReimbursementBatch(
  db: Database,
  workspaceId: string,
  actor: { id: string; name: string },
  batchId: string,
  invoiceId: string,
): Promise<ReimbursementBatchDto> {
  await db.transaction(async (tx) => {
    const batch = await lockBatchRow(tx, workspaceId, batchId);
    if (!batch) throw notFound('报销批次不存在');
    if (batch.status !== 'draft') throw conflict('已登记批次不能移除发票');
    const removed = await tx.run(
      'DELETE FROM reimbursement_batch_invoices WHERE workspace_id = ? AND batch_id = ? AND invoice_id = ?',
      [workspaceId, batchId, invoiceId],
    );
    if (removed.changes === 0) throw notFound('批次中没有该发票');
    await recordBatchEvent(tx, {
      workspaceId,
      batchId,
      actorUserId: actor.id,
      actorName: actor.name,
      action: 'invoice_removed',
      detail: { invoiceId },
    });
  });
  const detail = await getReimbursementBatch(db, workspaceId, batchId);
  if (!detail) throw notFound('报销批次不存在');
  return detail;
}

export async function updateReimbursementBatchInvoiceAmount(
  db: Database,
  workspaceId: string,
  actor: { id: string; name: string },
  batchId: string,
  invoiceId: string,
  input: { amountCents?: unknown },
): Promise<ReimbursementBatchDto> {
  const amountCents = amountFromInput(input.amountCents, '报销金额');
  await db.transaction(async (tx) => {
    const batch = await lockBatchRow(tx, workspaceId, batchId);
    if (!batch) throw notFound('报销批次不存在');
    if (batch.status !== 'draft') throw conflict('已登记批次不能调整金额');
    const member = await tx.get<{ amount_cents: number }>(
      'SELECT amount_cents FROM reimbursement_batch_invoices WHERE workspace_id = ? AND batch_id = ? AND invoice_id = ?',
      [workspaceId, batchId, invoiceId],
    );
    if (!member) throw notFound('批次中没有该发票');
    if (Number(member.amount_cents) === amountCents) return;
    await tx.run(
      'UPDATE reimbursement_batch_invoices SET amount_cents = ? WHERE workspace_id = ? AND batch_id = ? AND invoice_id = ?',
      [amountCents, workspaceId, batchId, invoiceId],
    );
    await recordBatchEvent(tx, {
      workspaceId,
      batchId,
      actorUserId: actor.id,
      actorName: actor.name,
      action: 'amount_updated',
      detail: { invoiceId, from: Number(member.amount_cents), to: amountCents },
    });
  });
  const detail = await getReimbursementBatch(db, workspaceId, batchId);
  if (!detail) throw notFound('报销批次不存在');
  return detail;
}

function parseRegisterItems(value: unknown, memberIds: Set<string>): Map<string, number> {
  if (value === undefined || value === null) return new Map();
  if (!Array.isArray(value)) throw badRequest('items 必须是数组');
  const result = new Map<string, number>();
  const errors: BatchValidationError[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') {
      throw badRequest('items 中的每一项必须是对象');
    }
    const item = raw as { invoiceId?: unknown; amountCents?: unknown };
    if (typeof item.invoiceId !== 'string' || !memberIds.has(item.invoiceId)) {
      throw badRequest('items 中包含不属于该批次的发票');
    }
    if (result.has(item.invoiceId)) {
      throw badRequest('items 中包含重复发票');
    }
    try {
      result.set(item.invoiceId, amountFromInput(item.amountCents, '报销金额'));
    } catch (error) {
      errors.push({
        invoiceId: item.invoiceId,
        invoiceNumber: null,
        reason: error instanceof Error ? error.message : '报销金额不合法',
      });
    }
  }
  if (errors.length) throw badRequest('登记金额不合法', { invoices: errors });
  return result;
}

export async function registerReimbursementBatch(
  db: Database,
  workspaceId: string,
  actor: { id: string; name: string },
  batchId: string,
  input: { reimbursementDate?: unknown; items?: unknown },
): Promise<ReimbursementBatchDto> {
  const reimbursementDate =
    input.reimbursementDate === undefined || input.reimbursementDate === null || input.reimbursementDate === ''
      ? todayIso()
      : String(input.reimbursementDate);
  if (!isValidDate(reimbursementDate)) {
    throw badRequest('报销日期必须是 YYYY-MM-DD 格式的有效日期');
  }

  await db.transaction(async (tx) => {
    const batch = await lockBatchRow(tx, workspaceId, batchId);
    if (!batch) throw notFound('报销批次不存在');
    if (batch.status !== 'draft') {
      throw conflict('批次已登记，不能重复提交', { status: batch.status });
    }

    const members = await getBatchMembers(tx, workspaceId, batchId);
    if (!members.length) throw badRequest('批次中没有发票');
    const memberIds = new Set(members.map((member) => member.invoice_id));
    const amounts = parseRegisterItems(input.items, memberIds);
    const rows = await getInvoiceRowsByIds(
      tx,
      workspaceId,
      members.map((member) => member.invoice_id),
    );
    const rowById = new Map(rows.map((row) => [row.id, row]));
    const errors: BatchValidationError[] = [];
    for (const member of members) {
      const row = rowById.get(member.invoice_id);
      if (!row) {
        errors.push({ invoiceId: member.invoice_id, invoiceNumber: null, reason: '发票不存在' });
        continue;
      }
      if (row.project_id !== batch.project_id) {
        errors.push({
          invoiceId: member.invoice_id,
          invoiceNumber: row.invoice_number,
          reason: '发票已不属于该批次的项目',
        });
      } else if (row.recognition_status !== 'confirmed') {
        errors.push({
          invoiceId: member.invoice_id,
          invoiceNumber: row.invoice_number,
          reason: '发票已不是已确认状态',
        });
      } else if (row.reimbursement_status !== 'unreimbursed') {
        errors.push({
          invoiceId: member.invoice_id,
          invoiceNumber: row.invoice_number,
          reason: '发票已登记报销',
        });
      }
    }
    if (errors.length) {
      throw badRequest('批次中有发票不符合登记条件，整批未登记', { invoices: errors });
    }

    const now = nowIso();
    const registered = await tx.run(
      `UPDATE reimbursement_batches
          SET status = 'registered', reimbursement_date = ?, registered_at = ?,
              registered_by = ?, updated_at = ?
        WHERE workspace_id = ? AND id = ? AND status = 'draft'`,
      [reimbursementDate, now, actor.id, now, workspaceId, batchId],
    );
    if (registered.changes !== 1) {
      throw conflict('批次已被其他请求登记，请刷新后重试');
    }

    let totalCents = 0;
    for (const member of members) {
      const amountCents = amounts.get(member.invoice_id) ?? Number(member.amount_cents);
      totalCents += amountCents;
      const updated = await tx.run(
        `UPDATE invoices
            SET reimbursement_status = 'reimbursed', reimbursed_amount_cents = ?,
                reimbursement_date = ?, arrival_date = NULL, arrived_amount_cents = NULL, updated_at = ?
          WHERE workspace_id = ? AND id = ? AND project_id = ?
            AND recognition_status = 'confirmed' AND reimbursement_status = 'unreimbursed'`,
        [amountCents, reimbursementDate, now, workspaceId, member.invoice_id, batch.project_id],
      );
      if (updated.changes !== 1) {
        throw conflict('发票状态已变化，请刷新后重试', { invoiceId: member.invoice_id });
      }
      await tx.run(
        'UPDATE reimbursement_batch_invoices SET amount_cents = ? WHERE workspace_id = ? AND batch_id = ? AND invoice_id = ?',
        [amountCents, workspaceId, batchId, member.invoice_id],
      );
      await recordEvent(tx, {
        workspaceId,
        invoiceId: member.invoice_id,
        actorUserId: actor.id,
        actorName: actor.name,
        action: 'batch_reimbursement_registered',
        detail: {
          batchId,
          batchName: batch.name,
          amountCents,
          reimbursementDate,
        },
      });
    }

    await recordBatchEvent(tx, {
      workspaceId,
      batchId,
      actorUserId: actor.id,
      actorName: actor.name,
      action: 'registered',
      detail: { invoiceCount: members.length, totalCents, reimbursementDate },
    });
  });

  const detail = await getReimbursementBatch(db, workspaceId, batchId);
  if (!detail) throw notFound('报销批次不存在');
  return detail;
}

export async function reimbursementBatchCsv(
  db: Database,
  workspaceId: string,
  batchId: string,
): Promise<{ batch: ReimbursementBatchDto; rows: string[][] } | null> {
  const batch = await getReimbursementBatch(db, workspaceId, batchId);
  if (!batch) return null;
  return {
    batch,
    rows: [INVOICE_CSV_HEADERS, ...invoiceCsvRows(batch.invoices.map((item) => item.invoice))],
  };
}
