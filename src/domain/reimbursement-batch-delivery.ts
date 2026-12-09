import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve, sep } from 'node:path';
import type { AppConfig } from '../config.ts';
import type { Database } from '../db/index.ts';
import { formatCents } from './money.ts';
import {
  getReimbursementBatch,
  type ReimbursementBatchDto,
  type ReimbursementBatchInvoiceDto,
} from './reimbursement-batches.ts';
import { createXlsx, type XlsxCell } from '../export/xlsx.ts';
import { createZip, type ZipEntryInput } from '../export/zip.ts';
import { nowIso } from '../util/time.ts';

export const DELIVERY_FORMAT_VERSION = '1.0';
export const APP_VERSION = process.env.APP_VERSION ?? '0.3.0';

export interface BatchDeliveryFile {
  originalName: string | null;
  storagePath: string;
  absolutePath: string | null;
  sizeBytes: number;
  sha256: string | null;
  exists: boolean;
}

export interface BatchDeliveryRow {
  index: number;
  item: ReimbursementBatchInvoiceDto;
  file: BatchDeliveryFile | null;
}

export interface MissingOriginal {
  index: number;
  invoiceNumber: string | null;
  invoiceId: string;
  originalName: string | null;
}

export interface BatchDeliverySnapshot {
  batch: ReimbursementBatchDto;
  rows: BatchDeliveryRow[];
  missingOriginals: MissingOriginal[];
  exportedAt: string;
  exportedBy: string;
  formatVersion: string;
  appVersion: string;
}

interface FileRow {
  invoice_id: string;
  original_name: string;
  storage_path: string;
  size_bytes: number | string;
  sha256: string;
}

function safeStoragePath(config: AppConfig, storagePath: string): string | null {
  const root = resolve(config.storageDir);
  const absolute = resolve(root, storagePath);
  if (absolute !== root && !absolute.startsWith(root + sep)) return null;
  return absolute;
}

function missingOf(row: BatchDeliveryRow): MissingOriginal {
  return {
    index: row.index,
    invoiceNumber: row.item.invoice.invoiceNumber ?? row.item.invoiceId,
    invoiceId: row.item.invoiceId,
    originalName: row.file?.originalName ?? null,
  };
}

export async function buildReimbursementBatchDeliverySnapshot(
  db: Database,
  config: AppConfig,
  workspaceId: string,
  batchId: string,
  actor: { id: string; name: string },
): Promise<BatchDeliverySnapshot | null> {
  const batch = await getReimbursementBatch(db, workspaceId, batchId);
  if (!batch) return null;

  const fileRows = await db.all<FileRow>(
    `SELECT f.invoice_id, f.original_name, f.storage_path, f.size_bytes, f.sha256
       FROM invoice_files f
       JOIN reimbursement_batch_invoices bi
         ON bi.invoice_id = f.invoice_id AND bi.workspace_id = f.workspace_id
      WHERE bi.workspace_id = ? AND bi.batch_id = ?`,
    [workspaceId, batchId],
  );
  const fileByInvoice = new Map(fileRows.map((row) => [row.invoice_id, row]));

  const rows: BatchDeliveryRow[] = batch.invoices.map((item, index) => {
    const fileRow = fileByInvoice.get(item.invoiceId);
    if (!fileRow) return { index: index + 1, item, file: null };
    const absolutePath = safeStoragePath(config, fileRow.storage_path);
    return {
      index: index + 1,
      item,
      file: {
        originalName: fileRow.original_name,
        storagePath: fileRow.storage_path,
        absolutePath,
        sizeBytes: Number(fileRow.size_bytes ?? 0),
        sha256: fileRow.sha256 ?? null,
        exists: Boolean(absolutePath && existsSync(absolutePath)),
      },
    };
  });

  return {
    batch,
    rows,
    missingOriginals: rows.filter((row) => !row.file?.exists).map(missingOf),
    exportedAt: nowIso(),
    exportedBy: actor.name,
    formatVersion: DELIVERY_FORMAT_VERSION,
    appVersion: APP_VERSION,
  };
}

function amountCell(cents: number | null | undefined): XlsxCell {
  return cents === null || cents === undefined ? null : { number: cents / 100, style: 2 };
}

function summaryRows(snapshot: BatchDeliverySnapshot): XlsxCell[][] {
  const { batch } = snapshot;
  const rows: XlsxCell[][] = [
    [{ text: '报销批次财务交付包', style: 1 }],
    [{ text: '批次名称' }, batch.name],
    [{ text: '项目' }, batch.projectName],
    [{ text: '批次状态' }, batch.statusLabel],
    [{ text: '报销日期' }, batch.reimbursementDate ?? '—'],
    [{ text: '登记时间' }, batch.registeredAt ?? '—'],
    [{ text: '导出时间' }, snapshot.exportedAt],
    [{ text: '操作人' }, snapshot.exportedBy],
    [{ text: '交付格式版本' }, snapshot.formatVersion],
    [{ text: '应用版本' }, snapshot.appVersion],
    [],
    [{ text: '汇总项目', style: 1 }, { text: '数值', style: 1 }],
    [{ text: '发票张数' }, batch.summary.invoiceCount],
    [{ text: '票面合计（元）' }, amountCell(batch.summary.faceTotalCents)],
    [{ text: '登记报销合计（元）' }, amountCell(batch.summary.registeredCents)],
    [{ text: '待到账合计（元）' }, amountCell(batch.summary.pendingArrivalCents)],
    [{ text: '已到账合计（元）' }, amountCell(batch.summary.arrivedCents)],
    [],
    [{ text: '缺失原件', style: 1 }, `${snapshot.missingOriginals.length} 个`],
  ];
  if (snapshot.missingOriginals.length) {
    rows.push(
      [{ text: '序号', style: 1 }, { text: '票号', style: 1 }, { text: '原件文件名', style: 1 }],
      ...snapshot.missingOriginals.map((item) => [
        item.index,
        item.invoiceNumber ?? item.invoiceId,
        item.originalName ?? '（无文件记录）',
      ]),
    );
  }
  return rows;
}

function detailRows(snapshot: BatchDeliverySnapshot): XlsxCell[][] {
  const rows: XlsxCell[][] = [
    [
      { text: '序号', style: 1 },
      { text: '发票号码', style: 1 },
      { text: '开票日期', style: 1 },
      { text: '销售方', style: 1 },
      { text: '票面金额（元）', style: 1 },
      { text: '报销金额（元）', style: 1 },
      { text: '到账状态', style: 1 },
      { text: '到账金额（元）', style: 1 },
      { text: '原件文件', style: 1 },
    ],
  ];
  for (const row of snapshot.rows) {
    const invoice = row.item.invoice;
    rows.push([
      row.index,
      invoice.invoiceNumber ?? '',
      invoice.issueDate ?? '',
      invoice.sellerName ?? '',
      amountCell(invoice.totalCents),
      amountCell(row.item.amountCents),
      invoice.reimbursementStatusLabel,
      amountCell(invoice.arrivedAmountCents),
      row.file?.exists ? (row.file.originalName ?? '') : '缺失',
    ]);
  }
  return rows;
}

export function buildBatchXlsx(snapshot: BatchDeliverySnapshot): Buffer {
  return createXlsx({
    title: `${snapshot.batch.name} 财务交付包`,
    creator: snapshot.exportedBy,
    createdAt: new Date(snapshot.exportedAt),
    sheets: [
      { name: '批次汇总', rows: summaryRows(snapshot), widths: [24, 32] },
      {
        name: '逐票明细',
        rows: detailRows(snapshot),
        widths: [6, 24, 12, 28, 16, 16, 20, 16, 30],
        freezeHeader: true,
      },
    ],
  });
}

function safeOriginalName(input: string | null, index: number): string {
  const raw = basename(input ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  const name = raw || `invoice-${index}.pdf`;
  return /\.pdf$/i.test(name) ? name : `${name}.pdf`;
}

function readme(snapshot: BatchDeliverySnapshot, includeXlsx: boolean): string {
  const lines = [
    '报销批次财务交付包',
    `批次：${snapshot.batch.name}`,
    `项目：${snapshot.batch.projectName}`,
    `导出时间：${snapshot.exportedAt}`,
    `操作人：${snapshot.exportedBy}`,
    `交付格式版本：${snapshot.formatVersion}`,
    `应用版本：${snapshot.appVersion}`,
    `发票张数：${snapshot.batch.summary.invoiceCount}`,
    `票面合计：${formatCents(snapshot.batch.summary.faceTotalCents)} 元`,
    `登记报销合计：${formatCents(snapshot.batch.summary.registeredCents)} 元`,
    includeXlsx ? '报销单：报销单.xlsx' : '',
    '',
    '逐票明细（编号与原件 ZIP 目录一致）：',
  ].filter((line, index) => line !== '' || index > 0);
  for (const row of snapshot.rows) {
    lines.push(
      `${String(row.index).padStart(2, '0')}. ${row.item.invoice.invoiceNumber ?? '（无票号）'} | ${
        row.item.invoice.issueDate ?? '—'
      } | ${row.item.invoice.sellerName ?? '—'} | 票面 ${formatCents(
        row.item.invoice.totalCents,
      )} | 报销 ${formatCents(row.item.amountCents)} | ${row.item.invoice.reimbursementStatusLabel}`,
    );
  }
  if (snapshot.missingOriginals.length) {
    lines.push('', '缺失原件：');
    for (const item of snapshot.missingOriginals) {
      lines.push(
        `${String(item.index).padStart(2, '0')}. ${item.invoiceNumber ?? item.invoiceId} | ${
          item.originalName ?? '（无文件记录）'
        }`,
      );
    }
  } else {
    lines.push('', '缺失原件：无');
  }
  return `${lines.join('\r\n')}\r\n`;
}

function originalEntries(snapshot: BatchDeliverySnapshot): ZipEntryInput[] {
  const entries: ZipEntryInput[] = [];
  for (const row of snapshot.rows) {
    if (!row.file?.exists || !row.file.absolutePath) continue;
    try {
      entries.push({
        name: `原件/${String(row.index).padStart(2, '0')}-${safeOriginalName(row.file.originalName, row.index)}`,
        data: readFileSync(row.file.absolutePath),
        store: true,
        date: new Date(snapshot.exportedAt),
      });
    } catch {
      // 快照之后文件被删除时跳过；XLSX/说明中的缺失状态仍以快照为准。
    }
  }
  return entries;
}

export function buildBatchOriginalsZip(snapshot: BatchDeliverySnapshot): Buffer {
  return createZip([
    ...originalEntries(snapshot),
    {
      name: '导出说明.txt',
      data: Buffer.from(readme(snapshot, false), 'utf8'),
      date: new Date(snapshot.exportedAt),
    },
  ]);
}

export function buildBatchDeliveryZip(snapshot: BatchDeliverySnapshot): Buffer {
  return createZip([
    { name: '报销单.xlsx', data: buildBatchXlsx(snapshot), date: new Date(snapshot.exportedAt) },
    ...originalEntries(snapshot),
    {
      name: '导出说明.txt',
      data: Buffer.from(readme(snapshot, true), 'utf8'),
      date: new Date(snapshot.exportedAt),
    },
  ]);
}
