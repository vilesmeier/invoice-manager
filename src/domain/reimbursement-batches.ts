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

export interface ReimbursementBatchArrivalAllocationDto {
  invoiceId: string;
  invoiceNumber: string | null;
  amountCents: number;
}

export interface ReimbursementBatchArrivalDto {
  id: string;
  receivedDate: string;
  amountCents: number;
  transactionRef: string;
  note: string | null;
  status: 'active' | 'reversed';
  statusLabel: string;
  createdBy: string | null;
  createdAt: string;
  reversedBy: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  replacesArrivalId: string | null;
  allocations: ReimbursementBatchArrivalAllocationDto[];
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
  arrivals: ReimbursementBatchArrivalDto[];
  events: ReimbursementBatchEventDto[];
}

export interface ReimbursementBatchListItem extends Omit<ReimbursementBatchDto, 'invoices' | 'arrivals' | 'events'> {}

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


interface BatchArrivalRow {
  id: string;
  received_date: string;
  amount_cents: number | string;
  transaction_ref: string;
  note: string | null;
  status: 'active' | 'reversed';
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
  reversed_by: string | null;
  reversed_by_name: string | null;
  reversed_at: string | null;
  reversal_reason: string | null;
  replaces_arrival_id: string | null;
}

interface BatchArrivalAllocationRow {
  arrival_id: string;
  invoice_id: string;
  invoice_number: string | null;
  amount_cents: number | string;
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
         COALESCE(SUM(CASE WHEN i.reimbursement_status IN ('reimbursed', 'received')
                           THEN CASE
                             WHEN (COALESCE(i.reimbursed_amount_cents, 0) - COALESCE(i.arrived_amount_cents, 0)) > 0
                             THEN COALESCE(i.reimbursed_amount_cents, 0) - COALESCE(i.arrived_amount_cents, 0)
                             ELSE 0
                           END
                           ELSE 0 END), 0) AS pending_cents,
         COALESCE(SUM(CASE WHEN i.reimbursement_status IN ('reimbursed', 'received')
                           THEN COALESCE(i.arrived_amount_cents, 0) ELSE 0 END), 0) AS arrived_cents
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
  const arrived = registered ? (invoice.arrivedAmountCents ?? 0) : 0;
  return {
    registeredCents: registered,
    pendingArrivalCents: Math.max(registered - arrived, 0),
    arrivedCents: arrived,
  };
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

async function getBatchArrivals(
  db: Database,
  workspaceId: string,
  batchId: string,
): Promise<ReimbursementBatchArrivalDto[]> {
  const rows = await db.all<BatchArrivalRow>(
    `SELECT id, received_date, amount_cents, transaction_ref, note, status,
            created_by, created_by_name, created_at, reversed_by, reversed_by_name,
            reversed_at, reversal_reason, replaces_arrival_id
       FROM reimbursement_batch_arrivals
      WHERE workspace_id = ? AND batch_id = ?
      ORDER BY created_at ASC, id ASC`,
    [workspaceId, batchId],
  );
  if (!rows.length) return [];
  const allocations = await db.all<BatchArrivalAllocationRow>(
    `SELECT a.arrival_id, a.invoice_id, i.invoice_number, a.amount_cents
       FROM reimbursement_batch_arrival_allocations a
       LEFT JOIN invoices i
         ON i.id = a.invoice_id AND i.workspace_id = a.workspace_id
      WHERE a.workspace_id = ? AND a.batch_id = ?
      ORDER BY a.created_at ASC, a.id ASC`,
    [workspaceId, batchId],
  );
  const allocationsByArrival = new Map<string, ReimbursementBatchArrivalAllocationDto[]>();
  for (const allocation of allocations) {
    const list = allocationsByArrival.get(allocation.arrival_id) ?? [];
    list.push({
      invoiceId: allocation.invoice_id,
      invoiceNumber: allocation.invoice_number,
      amountCents: Number(allocation.amount_cents),
    });
    allocationsByArrival.set(allocation.arrival_id, list);
  }
  return rows.map((row) => ({
    id: row.id,
    receivedDate: row.received_date,
    amountCents: Number(row.amount_cents),
    transactionRef: row.transaction_ref,
    note: row.note,
    status: row.status,
    statusLabel: row.status === 'active' ? '有效' : '已撤销',
    createdBy: row.created_by_name ?? row.created_by,
    createdAt: row.created_at,
    reversedBy: row.reversed_by_name ?? row.reversed_by,
    reversedAt: row.reversed_at,
    reversalReason: row.reversal_reason,
    replacesArrivalId: row.replaces_arrival_id,
    allocations: allocationsByArrival.get(row.id) ?? [],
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
  const arrivals = await getBatchArrivals(db, workspaceId, row.id);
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
    arrivals,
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

interface NormalizedArrivalAllocation {
  invoiceId: string;
  amountCents: number;
}

interface NormalizedArrivalInput {
  receivedDate: string;
  amountCents: number;
  transactionRef: string;
  note: string | null;
  idempotencyKey: string | null;
  allocations: NormalizedArrivalAllocation[];
}

function requiredText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') throw badRequest(`${field}必须是字符串`);
  const text = value.trim();
  if (!text) throw badRequest(`${field}不能为空`);
  if (text.length > max) throw badRequest(`${field}不能超过 ${max} 个字符`);
  return text;
}

function optionalText(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw badRequest(`${field}必须是字符串`);
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) throw badRequest(`${field}不能超过 ${max} 个字符`);
  return text;
}

function positiveCents(value: unknown, field: string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw badRequest(`${field}必须是正整数分`);
  }
  return parsed;
}

function normalizeArrivalInput(value: unknown): NormalizedArrivalInput {
  if (!value || typeof value !== 'object') throw badRequest('到账参数不合法');
  const input = value as Record<string, unknown>;
  const receivedDate = requiredText(input.receivedDate, '到账日期', 10);
  if (!isValidDate(receivedDate)) throw badRequest('到账日期必须是 YYYY-MM-DD 格式的有效日期');
  const amountCents = positiveCents(input.amountCents, '本次实收金额');
  const transactionRef = requiredText(input.transactionRef, '流水号', 120);
  const note = optionalText(input.note, '备注', 500);
  const idempotencyKey = optionalText(input.idempotencyKey, '幂等键', 100);
  if (!Array.isArray(input.allocations) || !input.allocations.length) {
    throw badRequest('请至少选择一张发票分配金额');
  }
  if (input.allocations.length > 200) throw badRequest('单次最多分配给 200 张发票');
  const allocations: NormalizedArrivalAllocation[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const raw of input.allocations) {
    if (!raw || typeof raw !== 'object') throw badRequest('逐票分配参数不合法');
    const item = raw as Record<string, unknown>;
    const invoiceId = requiredText(item.invoiceId, '发票 ID', 100);
    if (seen.has(invoiceId)) throw badRequest('逐票分配中包含重复发票');
    seen.add(invoiceId);
    const allocationCents = positiveCents(item.amountCents, '逐票分配金额');
    total += allocationCents;
    allocations.push({ invoiceId, amountCents: allocationCents });
  }
  if (total !== amountCents) {
    throw badRequest('逐票分配合计必须等于本次实收金额', {
      amountCents,
      allocationTotalCents: total,
    });
  }
  return { receivedDate, amountCents, transactionRef, note, idempotencyKey, allocations };
}

function normalizeReason(value: unknown): string {
  return requiredText(value, '更正/撤销原因', 500);
}

async function batchInvoiceState(
  db: Database,
  workspaceId: string,
  batchId: string,
): Promise<{
  members: BatchInvoiceRow[];
  rows: InvoiceJoinedRow[];
}> {
  const members = await getBatchMembers(db, workspaceId, batchId);
  const rows = await getInvoiceRowsByIds(db, workspaceId, members.map((member) => member.invoice_id));
  return { members, rows };
}

function validateAllocations(
  allocations: NormalizedArrivalAllocation[],
  members: BatchInvoiceRow[],
  rows: InvoiceJoinedRow[],
): void {
  const memberById = new Map(members.map((member) => [member.invoice_id, member]));
  const rowById = new Map(rows.map((row) => [row.id, row]));
  for (const allocation of allocations) {
    const member = memberById.get(allocation.invoiceId);
    const row = rowById.get(allocation.invoiceId);
    if (!member || !row) {
      throw badRequest('分配发票不属于当前批次', { invoiceId: allocation.invoiceId });
    }
    const registered = Number(member.amount_cents);
    const arrived = Number(row.arrived_amount_cents ?? 0);
    const remaining = Math.max(registered - arrived, 0);
    if (allocation.amountCents > remaining) {
      throw badRequest('分配金额超过该发票未到账金额', {
        invoiceId: allocation.invoiceId,
        remainingCents: remaining,
        allocationCents: allocation.amountCents,
      });
    }
  }
}

async function latestArrivalDate(
  db: Database,
  workspaceId: string,
  batchId: string,
  invoiceId: string,
): Promise<string | null> {
  const row = await db.get<{ received_date: string | null }>(
    `SELECT MAX(a.received_date) AS received_date
       FROM reimbursement_batch_arrival_allocations al
       JOIN reimbursement_batch_arrivals a
         ON a.id = al.arrival_id AND a.workspace_id = al.workspace_id
      WHERE al.workspace_id = ? AND al.batch_id = ? AND al.invoice_id = ?
        AND a.status = 'active'`,
    [workspaceId, batchId, invoiceId],
  );
  return row?.received_date ?? null;
}

async function applyArrivalDelta(
  db: Database,
  input: {
    workspaceId: string;
    batchId: string;
    invoiceId: string;
    deltaCents: number;
    memberAmountCents: number;
    receivedDate: string;
  },
): Promise<void> {
  const row = await db.get<{
    reimbursed_amount_cents: number | null;
    arrived_amount_cents: number | null;
    arrival_date: string | null;
  }>(
    `SELECT reimbursed_amount_cents, arrived_amount_cents, arrival_date
       FROM invoices WHERE workspace_id = ? AND id = ?`,
    [input.workspaceId, input.invoiceId],
  );
  if (!row) throw notFound('批次中的发票不存在');
  const currentArrived = Number(row.arrived_amount_cents ?? 0);
  const nextArrived = currentArrived + input.deltaCents;
  if (nextArrived < 0) throw conflict('发票到账金额不能为负数');
  const registered = Number(row.reimbursed_amount_cents ?? input.memberAmountCents);
  const nextStatus = registered > 0 && nextArrived >= registered ? 'received' : 'reimbursed';
  const nextDate =
    nextArrived > 0
      ? ((await latestArrivalDate(db, input.workspaceId, input.batchId, input.invoiceId)) ?? input.receivedDate)
      : null;
  const updated = await db.run(
    `UPDATE invoices
        SET arrived_amount_cents = ?, reimbursement_status = ?, arrival_date = ?, updated_at = ?
      WHERE workspace_id = ? AND id = ? AND COALESCE(arrived_amount_cents, 0) = ?`,
    [nextArrived, nextStatus, nextDate, nowIso(), input.workspaceId, input.invoiceId, currentArrived],
  );
  if (updated.changes !== 1) {
    throw conflict('发票到账金额已被其他请求修改，请刷新后重试', { invoiceId: input.invoiceId });
  }
}

async function insertArrival(
  db: Database,
  input: {
    workspaceId: string;
    batchId: string;
    actor: { id: string; name: string };
    normalized: NormalizedArrivalInput;
    replacesArrivalId?: string | null;
  },
): Promise<string> {
  const id = newId();
  const now = nowIso();
  await db.run(
    `INSERT INTO reimbursement_batch_arrivals
       (id, workspace_id, batch_id, received_date, amount_cents, transaction_ref, note,
        status, idempotency_key, created_by, created_by_name, created_at, updated_at,
        replaces_arrival_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.workspaceId,
      input.batchId,
      input.normalized.receivedDate,
      input.normalized.amountCents,
      input.normalized.transactionRef,
      input.normalized.note,
      input.normalized.idempotencyKey,
      input.actor.id,
      input.actor.name,
      now,
      now,
      input.replacesArrivalId ?? null,
    ],
  );
  return id;
}

async function insertAllocations(
  db: Database,
  input: {
    workspaceId: string;
    batchId: string;
    arrivalId: string;
    allocations: NormalizedArrivalAllocation[];
  },
): Promise<void> {
  const now = nowIso();
  for (const allocation of input.allocations) {
    await db.run(
      `INSERT INTO reimbursement_batch_arrival_allocations
         (id, workspace_id, batch_id, arrival_id, invoice_id, amount_cents, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        newId(),
        input.workspaceId,
        input.batchId,
        input.arrivalId,
        allocation.invoiceId,
        allocation.amountCents,
        now,
      ],
    );
  }
}

async function applyAllocations(
  db: Database,
  input: {
    workspaceId: string;
    batchId: string;
    actor: { id: string; name: string };
    normalized: NormalizedArrivalInput;
    members: BatchInvoiceRow[];
  },
): Promise<void> {
  const memberById = new Map(input.members.map((member) => [member.invoice_id, member]));
  for (const allocation of input.normalized.allocations) {
    const member = memberById.get(allocation.invoiceId);
    if (!member) throw badRequest('分配发票不属于当前批次');
    await applyArrivalDelta(db, {
      workspaceId: input.workspaceId,
      batchId: input.batchId,
      invoiceId: allocation.invoiceId,
      deltaCents: allocation.amountCents,
      memberAmountCents: Number(member.amount_cents),
      receivedDate: input.normalized.receivedDate,
    });
  }
}

export async function registerReimbursementBatchArrival(
  db: Database,
  workspaceId: string,
  actor: { id: string; name: string },
  batchId: string,
  value: unknown,
): Promise<ReimbursementBatchDto> {
  const normalized = normalizeArrivalInput(value);
  try {
    await db.transaction(async (tx) => {
      const batch = await lockBatchRow(tx, workspaceId, batchId);
      if (!batch) throw notFound('报销批次不存在');
      if (batch.status !== 'registered') throw badRequest('批次登记报销后才能登记到账');
      const { members, rows } = await batchInvoiceState(tx, workspaceId, batchId);
      if (!members.length) throw badRequest('批次中没有发票');
      if (normalized.idempotencyKey) {
        const duplicate = await tx.get<{ id: string }>(
          `SELECT id FROM reimbursement_batch_arrivals
            WHERE workspace_id = ? AND batch_id = ? AND idempotency_key = ?`,
          [workspaceId, batchId, normalized.idempotencyKey],
        );
        if (duplicate) throw conflict('重复的到账登记');
      }
      validateAllocations(normalized.allocations, members, rows);
      const arrivalId = await insertArrival(tx, {
        workspaceId,
        batchId,
        actor,
        normalized,
      });
      await insertAllocations(tx, {
        workspaceId,
        batchId,
        arrivalId,
        allocations: normalized.allocations,
      });
      await applyAllocations(tx, {
        workspaceId,
        batchId,
        actor,
        normalized,
        members,
      });
      await recordBatchEvent(tx, {
        workspaceId,
        batchId,
        actorUserId: actor.id,
        actorName: actor.name,
        action: 'arrival_registered',
        detail: {
          arrivalId,
          receivedDate: normalized.receivedDate,
          amountCents: normalized.amountCents,
          transactionRef: normalized.transactionRef,
          allocations: normalized.allocations,
        },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict('重复的到账登记');
    throw error;
  }
  const detail = await getReimbursementBatch(db, workspaceId, batchId);
  if (!detail) throw notFound('报销批次不存在');
  return detail;
}

async function reverseArrivalAllocations(
  db: Database,
  workspaceId: string,
  batchId: string,
  arrivalId: string,
  actor: { id: string; name: string },
  reason: string,
): Promise<BatchArrivalRow> {
  const arrival = await db.get<BatchArrivalRow>(
    `SELECT id, received_date, amount_cents, transaction_ref, note, status,
            created_by, created_by_name, created_at, reversed_by, reversed_by_name,
            reversed_at, reversal_reason, replaces_arrival_id
       FROM reimbursement_batch_arrivals
      WHERE workspace_id = ? AND batch_id = ? AND id = ?`,
    [workspaceId, batchId, arrivalId],
  );
  if (!arrival) throw notFound('到账记录不存在');
  if (arrival.status !== 'active') throw conflict('该到账记录已撤销');
  const allocations = await db.all<{ invoice_id: string; amount_cents: number }>(
    `SELECT invoice_id, amount_cents
       FROM reimbursement_batch_arrival_allocations
      WHERE workspace_id = ? AND batch_id = ? AND arrival_id = ?`,
    [workspaceId, batchId, arrivalId],
  );
  const now = nowIso();
  const updated = await db.run(
    `UPDATE reimbursement_batch_arrivals
        SET status = 'reversed', reversed_by = ?, reversed_by_name = ?,
            reversed_at = ?, reversal_reason = ?, updated_at = ?
      WHERE workspace_id = ? AND batch_id = ? AND id = ? AND status = 'active'`,
    [actor.id, actor.name, now, reason, now, workspaceId, batchId, arrivalId],
  );
  if (updated.changes !== 1) throw conflict('该到账记录已撤销');
  const { members } = await batchInvoiceState(db, workspaceId, batchId);
  const memberById = new Map(members.map((member) => [member.invoice_id, member]));
  for (const allocation of allocations) {
    const member = memberById.get(allocation.invoice_id);
    if (!member) throw conflict('到账分配对应的发票已不在批次中');
    await applyArrivalDelta(db, {
      workspaceId,
      batchId,
      invoiceId: allocation.invoice_id,
      deltaCents: -Number(allocation.amount_cents),
      memberAmountCents: Number(member.amount_cents),
      receivedDate: arrival.received_date,
    });
  }
  return { ...arrival, status: 'reversed' };
}

export async function correctReimbursementBatchArrival(
  db: Database,
  workspaceId: string,
  actor: { id: string; name: string },
  batchId: string,
  arrivalId: string,
  value: unknown,
): Promise<ReimbursementBatchDto> {
  const normalized = normalizeArrivalInput(value);
  const reason = normalizeReason((value as Record<string, unknown>)?.reason);
  try {
    await db.transaction(async (tx) => {
      const batch = await lockBatchRow(tx, workspaceId, batchId);
      if (!batch) throw notFound('报销批次不存在');
      if (batch.status !== 'registered') throw badRequest('批次登记报销后才能更正到账');
      if (normalized.idempotencyKey) {
        const duplicate = await tx.get<{ id: string }>(
          `SELECT id FROM reimbursement_batch_arrivals
            WHERE workspace_id = ? AND batch_id = ? AND idempotency_key = ?`,
          [workspaceId, batchId, normalized.idempotencyKey],
        );
        if (duplicate) throw conflict('重复的到账登记');
      }
      await reverseArrivalAllocations(tx, workspaceId, batchId, arrivalId, actor, reason);
      const { members, rows } = await batchInvoiceState(tx, workspaceId, batchId);
      validateAllocations(normalized.allocations, members, rows);
      const newArrivalId = await insertArrival(tx, {
        workspaceId,
        batchId,
        actor,
        normalized,
        replacesArrivalId: arrivalId,
      });
      await insertAllocations(tx, {
        workspaceId,
        batchId,
        arrivalId: newArrivalId,
        allocations: normalized.allocations,
      });
      await applyAllocations(tx, {
        workspaceId,
        batchId,
        actor,
        normalized,
        members,
      });
      await recordBatchEvent(tx, {
        workspaceId,
        batchId,
        actorUserId: actor.id,
        actorName: actor.name,
        action: 'arrival_corrected',
        detail: {
          originalArrivalId: arrivalId,
          arrivalId: newArrivalId,
          reason,
          amountCents: normalized.amountCents,
          allocations: normalized.allocations,
        },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict('重复的到账登记');
    throw error;
  }
  const detail = await getReimbursementBatch(db, workspaceId, batchId);
  if (!detail) throw notFound('报销批次不存在');
  return detail;
}

export async function reverseReimbursementBatchArrival(
  db: Database,
  workspaceId: string,
  actor: { id: string; name: string },
  batchId: string,
  arrivalId: string,
  value: unknown,
): Promise<ReimbursementBatchDto> {
  const reason = normalizeReason((value as Record<string, unknown>)?.reason);
  await db.transaction(async (tx) => {
    const batch = await lockBatchRow(tx, workspaceId, batchId);
    if (!batch) throw notFound('报销批次不存在');
    if (batch.status !== 'registered') throw badRequest('批次登记报销后才能撤销到账');
    await reverseArrivalAllocations(tx, workspaceId, batchId, arrivalId, actor, reason);
    await recordBatchEvent(tx, {
      workspaceId,
      batchId,
      actorUserId: actor.id,
      actorName: actor.name,
      action: 'arrival_reversed',
      detail: { arrivalId, reason },
    });
  });
  const detail = await getReimbursementBatch(db, workspaceId, batchId);
  if (!detail) throw notFound('报销批次不存在');
  return detail;
}
