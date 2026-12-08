import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { loadConfig, type AppConfig } from '../src/config.ts';
import type { Database } from '../src/db/index.ts';
import { openAndMigrate } from '../src/db/open.ts';
import { bootstrap } from '../src/bootstrap.ts';
import { createApp } from '../src/http/app.ts';
import { RecognitionQueue, ensureStorageDir } from '../src/pdf/recognize.ts';
import { OcrServiceError, recognizeWithOcr } from '../src/ocr/client.ts';

const OCR_PORT = 18095;
const OCR_URL = `http://127.0.0.1:${OCR_PORT}/v1/tools/ocr`;

let fakeServer: Server | null = null;
let appServer: Server;
let db: Database;
let baseUrl = '';
let workDir = '';
let cookie = '';
let queue: RecognitionQueue;
let scannedCateringId = '';
let scannedCateringV2Id = '';
let leadingZeroId = '';
let ocrRequests = 0;
let lastPurpose = '';
let lastAuth = '';
let truncateNext = false;

const scannedText = {
  catering: [
    '<｜ref｜>电子发票（普通发票）<｜/ref｜><｜box｜>[[40, 40, 420, 70]]<｜/box｜>',
    '<｜ref｜>发票号码：25312000000012345678<｜/ref｜><｜box｜>[[40, 90, 520, 120]]<｜/box｜>',
    '<｜ref｜>开票日期：2025年03月18日<｜/ref｜><｜box｜>[[40, 130, 420, 160]]<｜/box｜>',
    '<｜ref｜>购买方名称：北京云杉科技有限公司<｜/ref｜><｜box｜>[[40, 180, 520, 210]]<｜/box｜>',
    '<｜ref｜>销售方名称：上海青柚餐饮管理有限公司<｜/ref｜><｜box｜>[[40, 230, 620, 260]]<｜/box｜>',
    '<｜ref｜>价税合计（小写）¥106.00<｜/ref｜><｜box｜>[[40, 300, 460, 330]]<｜/box｜>',
  ].join('\n'),
  leadingZero: `电子发票（普通发票）
发票号码：00123456789012345678
开票日期：2025年03月18日
购买方名称：北京云杉科技有限公司
销售方名称：上海青柚餐饮管理有限公司
价税合计（小写）¥106.00`,
  red: `电子发票（普通发票）
红字发票
发票号码：25312000000099990001
开票日期：2025年03月20日
购买方名称：北京云杉科技有限公司
销售方名称：上海青柚餐饮管理有限公司
合计  -100.00  -13.00
价税合计（小写）¥-113.00`,
};

function sampleHash(name: string): string {
  return createHash('sha256').update(readFileSync(resolve('samples', name))).digest('hex');
}

const responseText = new Map<string, string>([
  [sampleHash('scanned-catering.pdf'), scannedText.catering],
  [sampleHash('scanned-catering-v2.pdf'), scannedText.catering],
  [sampleHash('scanned-leading-zero.pdf'), scannedText.leadingZero],
  [sampleHash('scanned-red.pdf'), scannedText.red],
]);

function parseMultipart(body: Buffer, boundary: string): Array<{ headers: string; data: Buffer }> {
  const delimiter = Buffer.from(`--${boundary}`);
  const parts: Array<{ headers: string; data: Buffer }> = [];
  let cursor = 0;
  while (true) {
    const start = body.indexOf(delimiter, cursor);
    if (start < 0) break;
    const partStart = start + delimiter.length;
    if (body.subarray(partStart, partStart + 2).toString('latin1') === '--') break;
    const next = body.indexOf(delimiter, partStart);
    if (next < 0) break;
    let part = body.subarray(partStart, next);
    if (part.subarray(0, 2).toString('latin1') === '\r\n') part = part.subarray(2);
    if (part.subarray(part.length - 2).toString('latin1') === '\r\n') {
      part = part.subarray(0, part.length - 2);
    }
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd >= 0) {
      parts.push({
        headers: part.subarray(0, headerEnd).toString('latin1'),
        data: part.subarray(headerEnd + 4),
      });
    }
    cursor = next;
  }
  return parts;
}

function startFakeOcr(): Promise<void> {
  return new Promise((done, fail) => {
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/tools/ocr') {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: { message: 'not found' } }));
        return;
      }
      lastAuth = String(req.headers.authorization ?? '');
      if (lastAuth !== 'Bearer test-key') {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks);
      const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(req.headers['content-type'] ?? ''));
      const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2];
      if (!boundary) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: 'missing boundary' } }));
        return;
      }
      const parts = parseMultipart(body, boundary);
      const purpose = parts.find((part) => /name="purpose"/.test(part.headers))?.data.toString('utf8') ?? '';
      const file = parts.find((part) => /name="file"/.test(part.headers))?.data;
      if (!purpose || !file) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: 'missing fields' } }));
        return;
      }
      lastPurpose = purpose;
      if (truncateNext) {
        truncateNext = false;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            id: 'ocr-truncated',
            object: 'ocr.result',
            created: Math.floor(Date.now() / 1000),
            purpose,
            page_count: 1,
            pages: [{ index: 0, text: '不完整文本', finish_reason: 'length' }],
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          }),
        );
        return;
      }
      const text = responseText.get(createHash('sha256').update(file).digest('hex'));
      if (!text) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: 'sample not registered' } }));
        return;
      }
      ocrRequests += 1;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          id: 'ocr-test-result',
          object: 'ocr.result',
          created: Math.floor(Date.now() / 1000),
          purpose,
          page_count: 1,
          pages: [{ index: 0, text, finish_reason: 'stop' }],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        }),
      );
    });
    server.once('error', fail);
    server.listen(OCR_PORT, '127.0.0.1', () => {
      fakeServer = server;
      done();
    });
  });
}

async function stopFakeOcr(): Promise<void> {
  const server = fakeServer;
  fakeServer = null;
  if (!server) return;
  await new Promise<void>((done) => server.close(() => done()));
}

async function request(
  path: string,
  options: { method?: string; json?: unknown; form?: FormData; cookie?: string } = {},
): Promise<{ status: number; data: any; text: string }> {
  const { method = 'GET', json, form } = options;
  const headers: Record<string, string> = {};
  const activeCookie = options.cookie ?? cookie;
  if (activeCookie) headers.cookie = activeCookie;
  let body: BodyInit | undefined;
  if (form) body = form;
  else if (json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const response = await fetch(baseUrl + path, { method, headers, body });
  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, data, text };
}

async function uploadPdf(name: string): Promise<{ status: string; invoiceId: string }> {
  const form = new FormData();
  const bytes = readFileSync(resolve('samples', name));
  form.append('files', new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), name);
  const response = await request('/api/invoices/upload', { method: 'POST', form });
  const first = response.data.results[0];
  return { status: first.status, invoiceId: first.invoiceId ?? '' };
}

async function waitForStatus(invoiceId: string, status: string, timeoutMs = 30000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await request(`/api/invoices/${invoiceId}`);
    if (response.data?.recognitionStatus === status) return response.data;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`等待 ${status} 超时`);
}

before(async () => {
  await startFakeOcr();

  mkdirSync(resolve('tmp'), { recursive: true });
  workDir = mkdtempSync(join(resolve('tmp'), 'ocr-test-'));
  mkdirSync(join(workDir, 'files'), { recursive: true });
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = join(workDir, 'ocr.db');
  process.env.DATA_DIR = workDir;
  process.env.INVOICE_STORAGE_DIR = join(workDir, 'files');
  process.env.AUTH_MODE = 'local';
  process.env.LOCAL_LOGIN_ENABLED = 'true';
  process.env.ADMIN_EMAIL = 'ocr-admin@example.com';
  process.env.ADMIN_PASSWORD = 'ocr-test-password';
  process.env.WORKSPACE_NAME = 'OCR 测试空间';
  process.env.OCR_ENABLED = 'true';
  process.env.OCR_API_URL = OCR_URL;
  process.env.OCR_API_KEY = 'test-key';
  process.env.OCR_PURPOSE = 'text_recognition';
  process.env.OCR_TIMEOUT_MS = '10000';
  process.env.LOG_LEVEL = 'error';

  const config = loadConfig();
  ensureStorageDir(config);
  const opened = await openAndMigrate(config);
  db = opened.db;
  await bootstrap(db, config);
  queue = new RecognitionQueue(db, config);
  const app = createApp({ config, db, queue });
  appServer = app.listen(0, '127.0.0.1');
  await once(appServer, 'listening');
  const address = appServer.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'ocr-admin@example.com', password: 'ocr-test-password' }),
  });
  assert.equal(login.status, 200);
  cookie = (login.headers.getSetCookie?.() ?? []).map((raw) => raw.split(';')[0]).join('; ');
});

after(async () => {
  if (appServer) await new Promise<void>((done) => appServer.close(() => done()));
  if (db) await db.close();
  await stopFakeOcr();
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

test('有文字层的 PDF 仍优先使用文字层，不调用 DeepSeek OCR', async () => {
  const uploaded = await uploadPdf('digital-normal-catering.pdf');
  const invoice = await waitForStatus(uploaded.invoiceId, 'needs_review');
  assert.equal(invoice.recognitionSource, 'text_layer');
  assert.equal(invoice.invoiceNumber, '25312000000012345678');
  assert.notEqual(invoice.fieldSources.invoiceNumber, 'ocr');
  assert.equal(ocrRequests, 0);
});

test('扫描件调用 DeepSeek OCR API，按版面 token 还原字段', async () => {
  const uploaded = await uploadPdf('scanned-catering.pdf');
  scannedCateringId = uploaded.invoiceId;
  const invoice = await waitForStatus(uploaded.invoiceId, 'needs_review');
  assert.equal(invoice.recognitionSource, 'ocr');
  assert.equal(invoice.invoiceNumber, '25312000000012345678');
  assert.equal(invoice.issueDate, '2025-03-18');
  assert.equal(invoice.totalCents, 10600);
  assert.equal(invoice.sellerName, '上海青柚餐饮管理有限公司');
  assert.equal(invoice.fieldSources.invoiceNumber, 'ocr');
  assert.equal(invoice.fieldSources.totalCents, 'ocr');
  assert.equal(lastPurpose, 'text_recognition');
  assert.equal(lastAuth, 'Bearer test-key');
  assert.equal(ocrRequests, 1);
});

test('DeepSeek OCR 保留前导零票号', async () => {
  const uploaded = await uploadPdf('scanned-leading-zero.pdf');
  leadingZeroId = uploaded.invoiceId;
  const invoice = await waitForStatus(uploaded.invoiceId, 'needs_review');
  assert.equal(invoice.invoiceNumber, '00123456789012345678');
  assert.equal(invoice.recognitionSource, 'ocr');
});

test('DeepSeek OCR 保留红字负数金额', async () => {
  const uploaded = await uploadPdf('scanned-red.pdf');
  const invoice = await waitForStatus(uploaded.invoiceId, 'needs_review');
  assert.equal(invoice.totalCents, -11300);
  assert.equal(invoice.taxCents, -1300);
  assert.equal(invoice.recognitionSource, 'ocr');
});

test('DeepSeek OCR 不可用时进入可重试失败，恢复后可重试成功', async () => {
  await stopFakeOcr();

  const uploaded = await uploadPdf('scanned-catering-v2.pdf');
  const failed = await waitForStatus(uploaded.invoiceId, 'failed');
  assert.equal(failed.recognitionError.code, 'ocr_unavailable');
  assert.match(failed.recognitionError.message, /DeepSeek OCR/);

  await startFakeOcr();
  const retry = await request(`/api/invoices/${uploaded.invoiceId}/retry`, { method: 'POST' });
  assert.equal(retry.status, 200);
  const recovered = await waitForStatus(uploaded.invoiceId, 'needs_review');
  scannedCateringV2Id = uploaded.invoiceId;
  assert.equal(recovered.invoiceNumber, '25312000000012345678');
  assert.equal(recovered.recognitionSource, 'ocr');
});

test('同票不同文件的扫描件仍会在确认时查重', async () => {
  const confirmFirst = await request(`/api/invoices/${scannedCateringId}/confirm`, { method: 'POST', json: {} });
  assert.equal(confirmFirst.status, 200, confirmFirst.text);
  assert.equal(confirmFirst.data.invoiceNumber, '25312000000012345678');

  const confirmSecond = await request(`/api/invoices/${scannedCateringV2Id}/confirm`, {
    method: 'POST',
    json: {},
  });
  assert.equal(confirmSecond.status, 409);
  assert.equal(confirmSecond.data.error.details.existingInvoiceId, scannedCateringId);
});

test('重新识别保留人工确认值', async () => {
  const invoice = await waitForStatus(leadingZeroId, 'needs_review');

  const patched = await request(`/api/invoices/${invoice.id}`, {
    method: 'PATCH',
    json: { invoiceNumber: '00999999999999999999' },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.fieldSources.invoiceNumber, 'manual');

  const retry = await request(`/api/invoices/${invoice.id}/retry`, { method: 'POST' });
  assert.equal(retry.status, 200);
  const again = await waitForStatus(invoice.id, 'needs_review');
  assert.equal(again.invoiceNumber, '00999999999999999999', '人工确认值不应被 OCR 覆盖');
  assert.equal(again.fieldSources.invoiceNumber, 'manual');
});

test('DeepSeek OCR 输出截断时整次失败', async () => {
  const config = {
    ocr: {
      enabled: true,
      apiUrl: OCR_URL,
      apiKey: 'test-key',
      purpose: 'text_recognition',
      timeoutMs: 10000,
    },
  } as unknown as AppConfig;
  truncateNext = true;
  try {
    await assert.rejects(
      recognizeWithOcr(config, new Uint8Array([1, 2, 3])),
      (error: unknown) => error instanceof OcrServiceError && error.code === 'ocr_truncated',
    );
  } finally {
    truncateNext = false;
  }
});
