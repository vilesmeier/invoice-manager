import type { AppConfig } from '../config.ts';

export interface OcrLine {
  page: number;
  x: number;
  y: number;
  text: string;
}

export interface OcrPage {
  page: number;
  width: number;
  height: number;
  text: string;
}

export interface OcrResult {
  engine: string;
  lang: string;
  pages: OcrPage[];
  lines: OcrLine[];
  text: string;
  durationMs: number;
}

export type OcrErrorCode =
  | 'ocr_disabled'
  | 'ocr_not_configured'
  | 'ocr_unavailable'
  | 'ocr_timeout'
  | 'ocr_failed'
  | 'ocr_invalid_response'
  | 'ocr_truncated'
  | 'ocr_no_text'
  | 'ocr_auth_failed'
  | 'ocr_rate_limited'
  | 'ocr_file_too_large';

export class OcrServiceError extends Error {
  readonly code: OcrErrorCode;

  constructor(code: OcrErrorCode, message: string) {
    super(message);
    this.name = 'OcrServiceError';
    this.code = code;
  }
}

interface DeepSeekOcrPage {
  index?: number;
  text?: unknown;
  finish_reason?: unknown;
}

interface DeepSeekOcrBody {
  pages?: unknown;
  page_count?: unknown;
  error?: {
    message?: unknown;
    code?: unknown;
    type?: unknown;
  };
}

interface TokenBlock {
  text: string;
  x: number;
  y: number;
}

// DeepSeek OCR 的版面 token：<｜ref｜>文本<｜/ref｜><｜box｜>[[x1, y1, x2, y2]]<｜/box｜>
const TOKEN_BLOCK =
  /<[｜|]ref[｜|]>([\s\S]*?)<[｜|]\/ref[｜|]>\s*<[｜|]box[｜|]>\s*\[\[([^\]]+)\]\]\s*<[｜|]\/box[｜|]>/g;
const TOKEN_MARKER = /<[｜|]\/?(?:ref|box)[｜|]>/g;

function finiteNumber(value: number): boolean {
  return Number.isFinite(value);
}

/**
 * 把 DeepSeek OCR 单页文本转换为发票解析器使用的行。
 * 有版面 token 时按 y 坐标聚行、x 排序；无 token 时按换行拆分。
 */
export function parseDeepSeekPageText(pageText: string, pageNumber: number): OcrLine[] {
  const blocks: TokenBlock[] = [];
  for (const match of pageText.matchAll(TOKEN_BLOCK)) {
    const text = (match[1] ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const coordinates = (match[2] ?? '')
      .split(',')
      .map((value) => Number(value.trim()));
    if (coordinates.length < 4 || coordinates.some((value) => !finiteNumber(value))) continue;
    blocks.push({ text, x: coordinates[0]!, y: coordinates[1]! });
  }

  if (!blocks.length) {
    return pageText
      .split(/\r?\n/)
      .map((line) => line.replace(TOKEN_MARKER, '').trim())
      .filter(Boolean)
      .map((text, index) => ({ page: pageNumber, x: 0, y: index * 10, text }));
  }

  blocks.sort((a, b) => (Math.abs(a.y - b.y) > 12 ? a.y - b.y : a.x - b.x));
  const grouped: Array<{ y: number; blocks: TokenBlock[] }> = [];
  for (const block of blocks) {
    const line = grouped.find((candidate) => Math.abs(candidate.y - block.y) <= 12);
    if (line) {
      line.blocks.push(block);
    } else {
      grouped.push({ y: block.y, blocks: [block] });
    }
  }

  return grouped
    .sort((a, b) => a.y - b.y)
    .map((line) => {
      const ordered = [...line.blocks].sort((a, b) => a.x - b.x);
      return {
        page: pageNumber,
        x: ordered[0]!.x,
        y: line.y,
        // 两个空格保留「单元格」边界，供明细行解析；字段正则本身会忽略空格。
        text: ordered.map((block) => block.text).join('  '),
      };
    });
}

function errorMessage(payload: DeepSeekOcrBody | null): string {
  const message = payload?.error?.message;
  return typeof message === 'string' && message.trim() ? message.trim() : '';
}

function errorCode(status: number, message: string): OcrErrorCode {
  if (status === 401 || status === 403) return 'ocr_auth_failed';
  if (status === 408 || status === 504) return 'ocr_timeout';
  if (status === 413 || /too large|100 MiB/i.test(message)) return 'ocr_file_too_large';
  if (status === 429) return 'ocr_rate_limited';
  if (status === 503) return 'ocr_unavailable';
  return 'ocr_failed';
}

function responseError(status: number, payload: DeepSeekOcrBody | null): OcrServiceError {
  const message = errorMessage(payload);
  if (/did not finish|timed out|timeout/i.test(message)) {
    return new OcrServiceError('ocr_timeout', `DeepSeek OCR 超时：${message}`);
  }
  const code = errorCode(status, message);
  const detail = message || `HTTP ${status}`;
  return new OcrServiceError(code, `DeepSeek OCR 返回错误：${detail}`);
}

/**
 * 调用 DeepSeek OCR 工具接口：
 * POST https://api.deepseek.com/v1/tools/ocr
 * multipart: file + purpose=text_recognition|rich_layout_recognition
 *
 * 响应按页返回；页面文本中的版面 token 会在 parseDeepSeekPageText 中还原为行。
 */
export async function recognizeWithOcr(config: AppConfig, pdf: Uint8Array): Promise<OcrResult> {
  if (!config.ocr.enabled) throw new OcrServiceError('ocr_disabled', 'OCR 未启用');
  if (!config.ocr.apiUrl || !config.ocr.apiKey) {
    throw new OcrServiceError(
      'ocr_not_configured',
      '未配置 OCR_API_URL 或 OCR_API_KEY（可用 DEEPSEEK_API_KEY）',
    );
  }

  let form: FormData;
  try {
    const bytes = new Uint8Array(pdf);
    form = new FormData();
    form.append('purpose', config.ocr.purpose);
    form.append(
      'file',
      new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }),
      'invoice.pdf',
    );
  } catch (error) {
    throw new OcrServiceError(
      'ocr_invalid_response',
      `无法读取 PDF 字节：${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const startedAt = Date.now();
  let response: Response;
  try {
    response = await fetch(config.ocr.apiUrl, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.ocr.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(config.ocr.timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new OcrServiceError(
        'ocr_timeout',
        `DeepSeek OCR 响应超时（${config.ocr.timeoutMs}ms）`,
      );
    }
    throw new OcrServiceError(
      'ocr_unavailable',
      `无法连接 DeepSeek OCR 接口：${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const text = await response.text();
  let payload: DeepSeekOcrBody | null = null;
  if (text.trim()) {
    try {
      payload = JSON.parse(text) as DeepSeekOcrBody;
    } catch {
      if (response.ok) {
        throw new OcrServiceError('ocr_invalid_response', 'DeepSeek OCR 返回的不是合法 JSON');
      }
    }
  }

  if (!response.ok) throw responseError(response.status, payload);
  if (payload?.error) throw responseError(response.status, payload);
  if (!Array.isArray(payload?.pages)) {
    throw new OcrServiceError('ocr_invalid_response', 'DeepSeek OCR 响应缺少 pages 数组');
  }

  const pages: OcrPage[] = [];
  const lines: OcrLine[] = [];
  for (const [index, rawPage] of (payload.pages as DeepSeekOcrPage[]).entries()) {
    const pageText = typeof rawPage?.text === 'string' ? rawPage.text : '';
    if (rawPage?.finish_reason !== 'stop') {
      throw new OcrServiceError(
        'ocr_truncated',
        `DeepSeek OCR 第 ${index + 1} 页输出被截断（finish_reason=${String(
          rawPage?.finish_reason ?? 'unknown',
        )}）`,
      );
    }
    const pageLines = parseDeepSeekPageText(pageText, index + 1);
    if (!pageLines.length) continue;
    pages.push({
      page: index + 1,
      width: 0,
      height: 0,
      text: pageLines.map((line) => line.text).join('\n'),
    });
    lines.push(...pageLines);
  }

  if (!lines.length) {
    throw new OcrServiceError('ocr_no_text', 'DeepSeek OCR 未返回可用文本');
  }

  return {
    engine: 'deepseek-ocr',
    lang: 'deepseek-ocr',
    pages,
    lines,
    text: pages.map((page) => page.text).join('\n'),
    durationMs: Date.now() - startedAt,
  };
}
