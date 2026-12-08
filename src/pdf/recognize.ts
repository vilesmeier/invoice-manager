import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { AppConfig } from '../config.ts';
import type { Database } from '../db/index.ts';
import {
  applyRecognitionSuccess,
  fieldLabel,
  getInvoiceRow,
  markRecognitionFailure,
  markRecognitionRunning,
} from '../domain/invoices.ts';
import { OcrServiceError, recognizeWithOcr } from '../ocr/client.ts';
import { parseInvoiceText, type ParsedInvoice } from './fields.ts';
import { extractPdfText } from './text.ts';
import { logger } from '../util/logger.ts';
import { nowIso } from '../util/time.ts';

const CRITICAL_FIELDS = ['invoiceNumber', 'issueDate', 'totalCents'] as const;

const MERGE_FIELDS = [
  'invoiceType',
  'invoiceCode',
  'invoiceNumber',
  'issueDate',
  'buyerName',
  'buyerTaxId',
  'sellerName',
  'sellerTaxId',
  'amountExclTaxCents',
  'taxCents',
  'totalCents',
  'remark',
  'issuerName',
] as const;

type MutableInvoice = Record<string, unknown> & ParsedInvoice;

function isEmptyValue(value: unknown): boolean {
  return value === null || value === undefined || value === '' || value === 'unknown';
}

function recomputeMissing(parsed: ParsedInvoice): string[] {
  const missing: string[] = [];
  if (!parsed.invoiceType || parsed.invoiceType === 'unknown') missing.push('invoiceType');
  if (!parsed.invoiceNumber) missing.push('invoiceNumber');
  if (!parsed.issueDate) missing.push('issueDate');
  if (parsed.totalCents === null) missing.push('totalCents');
  if (!parsed.sellerName) missing.push('sellerName');
  if (!parsed.buyerName) missing.push('buyerName');
  return missing;
}

/**
 * 文字层优先、OCR 补缺：
 * - 文字层缺失的字段用 OCR 值补齐，并标记来源；
 * - 两边都有但取值不同 → 记入冲突，保留文字层值，交由人工核对。
 */
function mergeParsed(
  textParsed: ParsedInvoice | null,
  ocrParsed: ParsedInvoice,
): { parsed: ParsedInvoice; fieldSources: Record<string, string> } {
  if (!textParsed) {
    const fieldSources: Record<string, string> = {};
    const source = ocrParsed as unknown as Record<string, unknown>;
    for (const key of MERGE_FIELDS) {
      if (!isEmptyValue(source[key])) fieldSources[key] = 'ocr';
    }
    return { parsed: ocrParsed, fieldSources };
  }

  const merged = {
    ...textParsed,
    conflicts: { ...textParsed.conflicts },
    warnings: [...textParsed.warnings],
  } as ParsedInvoice;
  const target = merged as unknown as Record<string, unknown>;
  const text = textParsed as unknown as Record<string, unknown>;
  const ocr = ocrParsed as unknown as Record<string, unknown>;
  const fieldSources: Record<string, string> = {};

  for (const key of MERGE_FIELDS) {
    const textValue = text[key];
    const ocrValue = ocr[key];
    if (isEmptyValue(textValue) && !isEmptyValue(ocrValue)) {
      target[key] = ocrValue;
      fieldSources[key] = 'ocr';
      merged.warnings.push(`${fieldLabel(key)} 由 DeepSeek OCR 补充`);
    } else if (!isEmptyValue(textValue) && !isEmptyValue(ocrValue) && String(textValue) !== String(ocrValue)) {
      merged.conflicts[key] = [...new Set([...(merged.conflicts[key] ?? []), String(textValue), String(ocrValue)])];
    }
  }

  if (merged.items.length === 0 && ocrParsed.items.length > 0) merged.items = ocrParsed.items;
  merged.isRed = textParsed.isRed || ocrParsed.isRed;
  merged.missing = recomputeMissing(merged);
  return { parsed: merged, fieldSources };
}

interface QueueItem {
  workspaceId: string;
  invoiceId: string;
  trigger: 'upload' | 'retry';
}

/**
 * 进程内识别队列：上传后异步识别，重试幂等（重复执行只会重算同一张发票）。
 * 只读取 PDF 文字层；扫描件通过 DeepSeek OCR API 补缺。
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
      // pdfjs 会接管（detach）传入的 ArrayBuffer，这里传入副本，保证后面的 OCR 还能读到原始字节
      const extracted = await extractPdfText(new Uint8Array(data), {
        maxPages: this.#config.upload.maxPages + 5,
      });

      const textParsed =
        extracted.charCount >= this.#config.recognition.minTextChars
          ? parseInvoiceText(extracted.lines, extracted.text, extracted.fragments)
          : null;
      const missingCritical = textParsed
        ? CRITICAL_FIELDS.filter((field) => textParsed.missing.includes(field))
        : [...CRITICAL_FIELDS];

      let parsed = textParsed;
      let source: 'text_layer' | 'ocr' = 'text_layer';
      let fieldSources: Record<string, string> = {};
      let ocrError: OcrServiceError | null = null;

      if (missingCritical.length > 0 && this.#config.ocr.enabled) {
        try {
          const ocr = await recognizeWithOcr(this.#config, data);
          const ocrParsed = parseInvoiceText(ocr.lines, ocr.text);
          const merged = mergeParsed(textParsed, ocrParsed);
          parsed = merged.parsed;
          fieldSources = merged.fieldSources;
          source = textParsed ? 'text_layer' : 'ocr';
          logger.info('ocr merged', {
            invoiceId: item.invoiceId,
            ocrFields: Object.keys(fieldSources).length,
            ocrLines: ocr.lines.length,
            durationMs: ocr.durationMs,
          });
        } catch (error) {
          ocrError =
            error instanceof OcrServiceError
              ? error
              : new OcrServiceError('ocr_failed', error instanceof Error ? error.message : String(error));
          logger.warn('ocr failed', { invoiceId: item.invoiceId, code: ocrError.code, message: ocrError.message });
          if (textParsed) {
            textParsed.warnings.push(`DeepSeek OCR 不可用（${ocrError.code}），仅使用 PDF 文字层结果`);
          }
        }
      }

      if (!parsed) {
        const code = ocrError?.code ?? 'no_text_layer';
        const message = ocrError
          ? `未检测到可用的 PDF 文字层，且 DeepSeek OCR 失败：${ocrError.message}。可重试或手工录入。`
          : '未检测到 PDF 文字层（可能是扫描件）。请启用 DeepSeek OCR（OCR_ENABLED=true）或手工录入。';
        await markRecognitionFailure(this.#db, item.workspaceId, item.invoiceId, {
          code,
          message,
          source: ocrError ? 'ocr' : 'text_layer',
          textChars: extracted.charCount,
          pageCount: extracted.pageCount,
          startedAt,
          trigger: item.trigger,
        });
        return;
      }

      if (parsed.missing.includes('invoiceNumber') && parsed.missing.includes('totalCents')) {
        await markRecognitionFailure(this.#db, item.workspaceId, item.invoiceId, {
          code: 'not_invoice',
          message: '未能识别出发票号码与价税合计，请人工核对或手工录入',
          source,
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
        source,
        fieldSources,
      });
      logger.info('recognition succeeded', {
        invoiceId: item.invoiceId,
        type: parsed.invoiceType,
        source,
        chars: extracted.charCount,
        ocrFields: Object.keys(fieldSources),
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
