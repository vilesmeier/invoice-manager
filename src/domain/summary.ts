import type { Database } from '../db/index.ts';

export interface ProjectSummary {
  projectId: string | null;
  name: string;
  status: 'active' | 'archived';
  invoiceCount: number;
  totalCents: number;
  registeredCents: number;
  pendingArrivalCents: number;
  arrivedCents: number;
  statusCounts: {
    unreimbursed: number;
    reimbursed: number;
    received: number;
  };
}

const SUMMARY_SELECT = `
  COUNT(i.id) AS invoice_count,
  COALESCE(SUM(i.total_cents), 0) AS total_cents,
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
                    THEN COALESCE(i.arrived_amount_cents, 0) ELSE 0 END), 0) AS arrived_cents,
  COALESCE(SUM(CASE WHEN i.reimbursement_status = 'unreimbursed' THEN 1 ELSE 0 END), 0) AS unreimbursed_count,
  COALESCE(SUM(CASE WHEN i.reimbursement_status = 'reimbursed' THEN 1 ELSE 0 END), 0) AS reimbursed_count,
  COALESCE(SUM(CASE WHEN i.reimbursement_status = 'received' THEN 1 ELSE 0 END), 0) AS received_count
`;

interface SummaryRow {
  invoice_count: number | null;
  total_cents: number | null;
  registered_cents: number | null;
  pending_cents: number | null;
  arrived_cents: number | null;
  unreimbursed_count: number | null;
  reimbursed_count: number | null;
  received_count: number | null;
}

function toSummary(row: SummaryRow | undefined): Omit<ProjectSummary, 'projectId' | 'name' | 'status'> {
  return {
    invoiceCount: Number(row?.invoice_count ?? 0),
    totalCents: Number(row?.total_cents ?? 0),
    registeredCents: Number(row?.registered_cents ?? 0),
    pendingArrivalCents: Number(row?.pending_cents ?? 0),
    arrivedCents: Number(row?.arrived_cents ?? 0),
    statusCounts: {
      unreimbursed: Number(row?.unreimbursed_count ?? 0),
      reimbursed: Number(row?.reimbursed_count ?? 0),
      received: Number(row?.received_count ?? 0),
    },
  };
}

/**
 * 项目汇总（仅统计已确认发票）：
 * - totalCents：票面价税合计
 * - registeredCents：已登记报销金额（已报销 + 已到账）
 * - pendingArrivalCents：已登记报销金额 - 已到账金额（支持部分到账）
 * - arrivedCents：实际到账金额（含历史单票到账和分次到账）
 */
export async function summarizeProject(
  db: Database,
  workspaceId: string,
  projectId: string,
): Promise<ProjectSummary | null> {
  const project = await db.get<{ id: string; name: string; status: 'active' | 'archived' }>(
    'SELECT id, name, status FROM projects WHERE workspace_id = ? AND id = ?',
    [workspaceId, projectId],
  );
  if (!project) return null;

  const row = await db.get<SummaryRow>(
    `SELECT ${SUMMARY_SELECT}
       FROM invoices i
      WHERE i.workspace_id = ? AND i.project_id = ? AND i.recognition_status = 'confirmed'`,
    [workspaceId, projectId],
  );

  return {
    projectId: project.id,
    name: project.name,
    status: project.status,
    ...toSummary(row),
  };
}

export async function summarizeAllProjects(db: Database, workspaceId: string): Promise<ProjectSummary[]> {
  const rows = await db.all<{ id: string; name: string; status: 'active' | 'archived' } & SummaryRow>(
    `SELECT p.id, p.name, p.status, ${SUMMARY_SELECT}
       FROM projects p
       LEFT JOIN invoices i
              ON i.project_id = p.id
             AND i.workspace_id = p.workspace_id
             AND i.recognition_status = 'confirmed'
      WHERE p.workspace_id = ?
      GROUP BY p.id, p.name, p.status, p.created_at
      ORDER BY p.status ASC, p.created_at ASC`,
    [workspaceId],
  );

  return rows.map((row) => ({
    projectId: row.id,
    name: row.name,
    status: row.status,
    ...toSummary(row),
  }));
}

/** 全空间汇总：收件箱数量 + 已确认发票的四类金额，用于台账页顶部。 */
export async function summarizeWorkspace(db: Database, workspaceId: string): Promise<{
  inboxCount: number;
  needsReviewCount: number;
  failedCount: number;
  confirmedCount: number;
  totalCents: number;
  registeredCents: number;
  pendingArrivalCents: number;
  arrivedCents: number;
}> {
  const row = await db.get<{ inbox_count: number | null; needs_review_count: number | null; failed_count: number | null }>(
    `SELECT SUM(CASE WHEN project_id IS NULL THEN 1 ELSE 0 END) AS inbox_count,
            SUM(CASE WHEN recognition_status = 'needs_review' THEN 1 ELSE 0 END) AS needs_review_count,
            SUM(CASE WHEN recognition_status = 'failed' THEN 1 ELSE 0 END) AS failed_count
       FROM invoices WHERE workspace_id = ?`,
    [workspaceId],
  );
  const confirmed = await db.get<SummaryRow>(
    `SELECT ${SUMMARY_SELECT} FROM invoices i
      WHERE i.workspace_id = ? AND i.recognition_status = 'confirmed'`,
    [workspaceId],
  );
  const summary = toSummary(confirmed);
  return {
    inboxCount: Number(row?.inbox_count ?? 0),
    needsReviewCount: Number(row?.needs_review_count ?? 0),
    failedCount: Number(row?.failed_count ?? 0),
    confirmedCount: summary.invoiceCount,
    totalCents: summary.totalCents,
    registeredCents: summary.registeredCents,
    pendingArrivalCents: summary.pendingArrivalCents,
    arrivedCents: summary.arrivedCents,
  };
}
