import type { Database } from '../db/index.ts';

export interface DuplicateMatch {
  id: string;
  invoiceNumber: string | null;
  invoiceCode: string | null;
  totalCents: number | null;
  issueDate: string | null;
  projectId: string | null;
  recognitionStatus: string;
  fileId: string | null;
  originalName?: string | null;
}

/** 文件级查重：同一工作空间内 SHA-256 完全相同即视为同一份原件。 */
export async function findFileBySha(
  db: Database,
  workspaceId: string,
  sha256: string,
): Promise<(DuplicateMatch & { originalName: string }) | null> {
  const row = await db.get<{
    id: string;
    invoice_number: string | null;
    invoice_code: string | null;
    total_cents: number | null;
    issue_date: string | null;
    project_id: string | null;
    recognition_status: string;
    file_id: string | null;
    original_name: string;
  }>(
    `SELECT i.id, i.invoice_number, i.invoice_code, i.total_cents, i.issue_date,
            i.project_id, i.recognition_status, i.file_id, f.original_name
       FROM invoice_files f
       JOIN invoices i ON i.id = f.invoice_id
      WHERE f.workspace_id = ? AND f.sha256 = ?
      LIMIT 1`,
    [workspaceId, sha256],
  );
  if (!row) return null;
  return {
    id: row.id,
    invoiceNumber: row.invoice_number,
    invoiceCode: row.invoice_code,
    totalCents: row.total_cents,
    issueDate: row.issue_date,
    projectId: row.project_id,
    recognitionStatus: row.recognition_status,
    fileId: row.file_id,
    originalName: row.original_name,
  };
}

/** 票号级查重：确认入库前按规范化 dedup_key 精确比对。 */
export async function findInvoiceByDedupKey(
  db: Database,
  workspaceId: string,
  dedupKey: string,
  excludeInvoiceId: string | null = null,
): Promise<DuplicateMatch | null> {
  const row = await db.get<{
    id: string;
    invoice_number: string | null;
    invoice_code: string | null;
    total_cents: number | null;
    issue_date: string | null;
    project_id: string | null;
    recognition_status: string;
    file_id: string | null;
  }>(
    `SELECT id, invoice_number, invoice_code, total_cents, issue_date, project_id,
            recognition_status, file_id
       FROM invoices
      WHERE workspace_id = ? AND dedup_key = ? AND id <> ?
      LIMIT 1`,
    [workspaceId, dedupKey, excludeInvoiceId ?? ''],
  );
  if (!row) return null;
  return {
    id: row.id,
    invoiceNumber: row.invoice_number,
    invoiceCode: row.invoice_code,
    totalCents: row.total_cents,
    issueDate: row.issue_date,
    projectId: row.project_id,
    recognitionStatus: row.recognition_status,
    fileId: row.file_id,
  };
}

/**
 * 疑似重复：票号缺失或不同，但「同一销方 + 同一开票日期 + 同一价税合计」。
 * 只提示，不阻断，由人工判断。
 */
export async function findFuzzyDuplicates(
  db: Database,
  workspaceId: string,
  input: {
    sellerName?: string | null;
    sellerTaxId?: string | null;
    issueDate?: string | null;
    totalCents?: number | null;
  },
  excludeInvoiceId: string | null = null,
): Promise<DuplicateMatch[]> {
  if (!input.issueDate || input.totalCents === null || input.totalCents === undefined) return [];
  const sellerClause: string[] = [];
  const params: Array<string | number | null> = [workspaceId, input.issueDate, input.totalCents];
  if (input.sellerTaxId) {
    sellerClause.push('seller_tax_id = ?');
    params.push(input.sellerTaxId);
  }
  if (input.sellerName) {
    sellerClause.push("(seller_name = ? AND (seller_tax_id IS NULL OR seller_tax_id = ''))");
    params.push(input.sellerName);
  }
  if (!sellerClause.length) return [];

  params.push(excludeInvoiceId ?? '');
  const rows = await db.all<{
    id: string;
    invoice_number: string | null;
    invoice_code: string | null;
    total_cents: number | null;
    issue_date: string | null;
    project_id: string | null;
    recognition_status: string;
    file_id: string | null;
  }>(
    `SELECT id, invoice_number, invoice_code, total_cents, issue_date, project_id,
            recognition_status, file_id
       FROM invoices
      WHERE workspace_id = ?
        AND issue_date = ?
        AND total_cents = ?
        AND (${sellerClause.join(' OR ')})
        AND id <> ?
        AND recognition_status IN ('needs_review', 'confirmed')
      LIMIT 10`,
    params,
  );
  return rows.map((row) => ({
    id: row.id,
    invoiceNumber: row.invoice_number,
    invoiceCode: row.invoice_code,
    totalCents: row.total_cents,
    issueDate: row.issue_date,
    projectId: row.project_id,
    recognitionStatus: row.recognition_status,
    fileId: row.file_id,
  }));
}
