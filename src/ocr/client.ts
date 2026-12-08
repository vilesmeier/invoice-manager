import type { AppConfig } from '../config.ts';

export interface OcrLine {
  page: number;
  x: number;
  y: number;
  text: string;
}

export interface OcrResult {
  engine: string;
  lang: string;
  pages: Array<{ page: number; width: number; height: number; text: string }>;
  lines: OcrLine[];
  text: string;
  durationMs: number;
}

export type OcrErrorCode =
  | 'ocr_disabled'
  | 'ocr_unavailable'
  | 'ocr_timeout'
  | 'ocr_failed'
  | 'ocr_invalid_response'
  | 'ocr_no_images';

export class OcrServiceError extends Error {
  readonly code: OcrErrorCode;

  constructor(code: OcrErrorCode, message: string) {
    super(message);
    this.name = 'OcrServiceError';
    this.code = code;
  }
}

/**
 * 调用独立部署的本地 OCR 服务。
 * 任何失败都会抛出带错误码的 OcrServiceError，由识别队列转换为「可重试的失败」。
 */
export async function recognizeWithOcr(config: AppConfig, pdf: Uint8Array): Promise<OcrResult> {
  if (!config.ocr.enabled) throw new OcrServiceError('ocr_disabled', 'OCR 未启用');
  if (!config.ocr.serviceUrl) {
    throw new OcrServiceError('ocr_unavailable', '未配置 OCR_SERVICE_URL');
  }
  const endpoint = `${config.ocr.serviceUrl.replace(/\/$/, '')}/ocr`;
  let form: FormData;
  try {
    // 复制一份字节，避免上游库（如 pdfjs）分离缓冲区后无法读取
    const bytes = new Uint8Array(pdf);
    form = new FormData();
    form.append('file', new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), 'invoice.pdf');
  } catch (error) {
    throw new OcrServiceError(
      'ocr_invalid_response',
      `无法读取 PDF 字节：${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(config.ocr.timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new OcrServiceError(
        'ocr_timeout',
        `OCR 服务响应超时（${config.ocr.timeoutMs}ms）`,
      );
    }
    throw new OcrServiceError(
      'ocr_unavailable',
      `无法连接 OCR 服务：${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const payload = (await response.json()) as { error?: { message?: string } };
      if (payload?.error?.message) detail = payload.error.message;
    } catch {
      // 忽略非 JSON 响应
    }
    throw new OcrServiceError('ocr_failed', `OCR 服务返回错误：${detail}`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OcrServiceError('ocr_invalid_response', 'OCR 服务返回的不是合法 JSON');
  }
  const data = payload as Partial<OcrResult> & { warning?: string };
  if (data.warning === 'no_embedded_images') {
    throw new OcrServiceError('ocr_no_images', '扫描件中未提取到可用图像');
  }
  if (!Array.isArray(data.lines)) {
    throw new OcrServiceError('ocr_invalid_response', 'OCR 响应缺少 lines 字段');
  }
  return {
    engine: data.engine ?? 'unknown',
    lang: data.lang ?? '',
    pages: Array.isArray(data.pages) ? data.pages : [],
    lines: data.lines,
    text: typeof data.text === 'string' ? data.text : '',
    durationMs: Number(data.durationMs ?? 0),
  };
}
