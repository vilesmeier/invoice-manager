import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { AppConfig } from '../config.ts';
import type { Database } from '../db/index.ts';
import { findFileBySha } from './dedupe.ts';
import { createUploadedInvoice } from './invoices.ts';
import { countPdfPages } from '../pdf/text.ts';
import {
  absoluteStoragePath,
  buildStoragePath,
  ensureParentDir,
  type RecognitionQueue,
} from '../pdf/recognize.ts';
import { newId } from '../util/time.ts';

export type IngestSource = 'upload' | 'email';

export interface IngestInput {
  workspaceId: string;
  userId: string;
  actorName: string;
  buffer: Uint8Array;
  originalName: string;
  source?: IngestSource;
  sourceMeta?: Record<string, unknown> | null;
  maxBytes?: number;
  maxPages?: number;
}

export interface IngestResult {
  status: 'accepted' | 'duplicate' | 'rejected';
  invoiceId?: string;
  duplicateInvoiceId?: string;
  message?: string;
  pageCount?: number;
  sha256?: string;
  sizeBytes?: number;
}

function normalizeOriginalName(name: string): string {
  const withoutPath = name.split(/[\\/]/).pop() ?? name;
  return withoutPath.slice(0, 200) || 'invoice.pdf';
}

/**
 * 共享入库管线：文件校验 → SHA-256 去重 → 落盘 → 建发票 → 入识别队列。
 * 手动上传与邮箱导入都走这里，保证校验、存储、查重与识别行为一致。
 */
export async function ingestPdf(
  db: Database,
  config: AppConfig,
  queue: RecognitionQueue,
  input: IngestInput,
): Promise<IngestResult> {
  const maxBytes = input.maxBytes ?? config.upload.maxFileBytes;
  const maxPages = input.maxPages ?? config.upload.maxPages;
  const buffer = input.buffer;
  const originalName = normalizeOriginalName(input.originalName);

  if (buffer.length < 5 || Buffer.from(buffer.subarray(0, 5)).toString('latin1') !== '%PDF-') {
    return { status: 'rejected', message: '不是有效的 PDF 文件' };
  }
  if (buffer.length > maxBytes) {
    return {
      status: 'rejected',
      message: `文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB 限制`,
    };
  }

  const sha256 = createHash('sha256').update(buffer).digest('hex');
  const duplicate = await findFileBySha(db, input.workspaceId, sha256);
  if (duplicate) {
    return {
      status: 'duplicate',
      duplicateInvoiceId: duplicate.id,
      message: '该 PDF 已存在（文件 SHA-256 相同）',
      sha256,
      sizeBytes: buffer.length,
    };
  }

  let pageCount: number;
  try {
    pageCount = await countPdfPages(new Uint8Array(buffer));
  } catch (error) {
    return {
      status: 'rejected',
      message: `PDF 解析失败：${error instanceof Error ? error.message : String(error)}`,
      sha256,
      sizeBytes: buffer.length,
    };
  }
  if (pageCount > maxPages) {
    return {
      status: 'rejected',
      message: `PDF 页数 ${pageCount} 超过限制 ${maxPages} 页`,
      sha256,
      sizeBytes: buffer.length,
    };
  }

  const fileId = newId();
  const storagePath = buildStoragePath(input.workspaceId, fileId);
  const absolutePath = absoluteStoragePath(config, storagePath);
  ensureParentDir(absolutePath);
  writeFileSync(absolutePath, buffer);

  const created = await createUploadedInvoice(db, {
    workspaceId: input.workspaceId,
    userId: input.userId,
    actorName: input.actorName,
    storagePath,
    originalName,
    sha256,
    sizeBytes: buffer.length,
    mimeType: 'application/pdf',
    pageCount,
    source: input.source ?? 'upload',
    sourceMeta: input.sourceMeta ?? null,
  });
  queue.enqueue({ workspaceId: input.workspaceId, invoiceId: created.invoiceId, trigger: 'upload' });

  return {
    status: 'accepted',
    invoiceId: created.invoiceId,
    pageCount,
    sha256,
    sizeBytes: buffer.length,
  };
}
