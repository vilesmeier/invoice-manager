import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { AppConfig } from '../config.ts';
import type { Database } from '../db/index.ts';
import {
  applyRecognitionSuccess,
  getInvoiceRow,
  markRecognitionFailure,
  markRecognitionRunning,
} from '../domain/invoices.ts';
import { parseInvoiceText } from './fields.ts';
import { extractPdfText } from './text.ts';
import { logger } from '../util/logger.ts';
import { nowIso } from '../util/time.ts';

interface QueueItem {
  workspaceId: string;
  invoiceId: string;
  trigger: 'upload' | 'retry';
}

/**
 * 进程内识别队列：上传后异步识别，重试幂等（重复执行只会重算同一张发票）。
 * 只读取 PDF 文字层；扫描件在第二阶段接入本地 OCR。
 */
export class RecognitionQueue {
  #db: Database;
  #config: AppConfig;
  #items: QueueItem[] = [];
  #active = 0;
  #idleResolvers: Array<() => void> = [];

  constructor(db: Database, config: AppConfig) {
    this.#db = db;
    this.#config = config;
  }

  enqueue(item: QueueItem): void {
    this.#items.push(item);
    this.#drain();
  }

  get size(): number {
    return this.#items.length + this.#active;
  }

  async idle(): Promise<void> {
    if (this.size === 0) return;
    await new Promise<void>((resolve) => this.#idleResolvers.push(resolve));
  }

  #drain(): void {
    while (this.#active < this.#config.recognition.concurrency && this.#items.length) {
      const item = this.#items.shift()!;
      this.#active += 1;
      void this.#run(item).finally(() => {
        this.#active -= 1;
        if (this.size === 0) {
          const resolvers = this.#idleResolvers;
          this.#idleResolvers = [];
          for (const resolveFn of resolvers) resolveFn();
        }
        this.#drain();
      });
    }
  }

  async #run(item: QueueItem): Promise<void> {
    const startedAt = nowIso();
    try {
      const invoice = await getInvoiceRow(this.#db, item.workspaceId, item.invoiceId);
      if (!invoice) return;
      if (invoice.recognition_status === 'confirmed') return;

      await markRecognitionRunning(this.#db, item.workspaceId, item.invoiceId);
      const fileRow = await this.#db.get<{ storage_path: string }>(
        'SELECT storage_path FROM invoice_files WHERE workspace_id = ? AND invoice_id = ?',
        [item.workspaceId, item.invoiceId],
      );
      if (!fileRow) {
        await markRecognitionFailure(this.#db, item.workspaceId, item.invoiceId, {
          code: 'file_missing',
          message: '原件记录缺失，无法识别',
          source: 'text_layer',
          textChars: 0,
          pageCount: 0,
          startedAt,
          trigger: item.trigger,
        });
        return;
      }

      const absolutePath = this.#resolveStoragePath(fileRow.storage_path);
      const data = new Uint8Array(readFileSync(absolutePath));
      const extracted = await extractPdfText(data, { maxPages: this.#config.upload.maxPages + 5 });

      if (extracted.charCount < this.#config.recognition.minTextChars) {
        await markRecognitionFailure(this.#db, item.workspaceId, item.invoiceId, {
          code: 'no_text_layer',
          message:
            '未检测到 PDF 文字层（可能是扫描件）。第一阶段需手工录入；本地 OCR 将在第二阶段接入。',
          source: 'text_layer',
          textChars: extracted.charCount,
          pageCount: extracted.pageCount,
          startedAt,
          trigger: item.trigger,
        });
        return;
      }

      const parsed = parseInvoiceText(extracted.lines, extracted.text);
      if (parsed.missing.includes('invoiceNumber') && parsed.missing.includes('totalCents')) {
        await markRecognitionFailure(this.#db, item.workspaceId, item.invoiceId, {
          code: 'not_invoice',
          message: '未能从文字层识别出发票号码与价税合计，请人工核对或手工录入',
          source: 'text_layer',
          textChars: extracted.charCount,
          pageCount: extracted.pageCount,
          startedAt,
          trigger: item.trigger,
        });
        return;
      }

      await applyRecognitionSuccess(this.#db, item.workspaceId, item.invoiceId, parsed, {
        textChars: extracted.charCount,
        pageCount: extracted.pageCount,
        startedAt,
      });
      logger.info('recognition succeeded', {
        invoiceId: item.invoiceId,
        type: parsed.invoiceType,
        chars: extracted.charCount,
      });
    } catch (error) {
      logger.error('recognition crashed', {
        invoiceId: item.invoiceId,
        message: error instanceof Error ? error.message : String(error),
      });
      try {
        await markRecognitionFailure(this.#db, item.workspaceId, item.invoiceId, {
          code: 'internal_error',
          message: `识别过程出错：${error instanceof Error ? error.message : String(error)}`,
          source: 'text_layer',
          textChars: 0,
          pageCount: 0,
          startedAt,
          trigger: item.trigger,
        });
      } catch (innerError) {
        logger.error('failed to mark recognition failure', {
          invoiceId: item.invoiceId,
          message: innerError instanceof Error ? innerError.message : String(innerError),
        });
      }
    }
  }

  #resolveStoragePath(storagePath: string): string {
    // 数据库只保存相对路径，避免容器重建后绝对路径失效
    return resolve(this.#config.storageDir, storagePath);
  }
}

export function ensureStorageDir(config: AppConfig): void {
  mkdirSync(config.storageDir, { recursive: true });
}

/** 生成按工作空间/年月分层的相对存储路径。 */
export function buildStoragePath(workspaceId: string, fileId: string, date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  return join(workspaceId, `${yyyy}${mm}`, `${fileId}.pdf`);
}

export function absoluteStoragePath(config: AppConfig, storagePath: string): string {
  return join(config.storageDir, storagePath);
}

export function ensureParentDir(absolutePath: string): void {
  mkdirSync(dirname(absolutePath), { recursive: true });
}
