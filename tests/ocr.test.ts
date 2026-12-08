import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import type { Database } from '../src/db/index.ts';
import { openAndMigrate } from '../src/db/open.ts';
import { bootstrap } from '../src/bootstrap.ts';
import { createApp } from '../src/http/app.ts';
import { RecognitionQueue, ensureStorageDir } from '../src/pdf/recognize.ts';
import { startOcrService } from '../ocr-service/server.mjs';

const OCR_PORT = 18095;
const OCR_URL = `http://127.0.0.1:${OCR_PORT}`;

let ocrRuntime: Awaited<ReturnType<typeof startOcrService>> | null = null;
let appServer: Server;
let db: Database;
let baseUrl = '';
let workDir = '';
let cookie = '';
let queue: RecognitionQueue;
let scannedCateringId = '';
let scannedCateringV2Id = '';
let leadingZeroId = '';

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

async function uploadPdf(name: string, cookieValue = cookie): Promise<{ status: string; invoiceId: string }> {
  const form = new FormData();
  const bytes = readFileSync(resolve('samples', name));
  form.append('files', new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), name);
  const response = await request('/api/invoices/upload', { method: 'POST', form, cookie: cookieValue });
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
  ocrRuntime = await startOcrService({ port: OCR_PORT, langPath: resolve('ocr-service', 'tessdata'), cachePath: resolve('tmp', 'ocr-cache'), maxPages: 3 });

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
  process.env.OCR_SERVICE_URL = OCR_URL;
  process.env.OCR_TIMEOUT_MS = '120000';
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
  if (ocrRuntime) await ocrRuntime.close().catch(() => undefined);
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

test('OCR 服务健康检查可用', async () => {
  const response = await fetch(`${OCR_URL}/healthz`);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.status, 'ok');
  assert.equal(data.lang, 'chi_sim');
});

test('有文字层的 PDF 仍优先使用文字层', async () => {
  const uploaded = await uploadPdf('digital-normal-catering.pdf');
  const invoice = await waitForStatus(uploaded.invoiceId, 'needs_review');
  assert.equal(invoice.recognitionSource, 'text_layer');
  assert.equal(invoice.invoiceNumber, '25312000000012345678');
  assert.notEqual(invoice.fieldSources.invoiceNumber, 'ocr');
});

test('扫描件通过本地 OCR 提取票号、日期与金额', async () => {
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
});

test('OCR 保留前导零票号', async () => {
  const uploaded = await uploadPdf('scanned-leading-zero.pdf');
  leadingZeroId = uploaded.invoiceId;
  const invoice = await waitForStatus(uploaded.invoiceId, 'needs_review');
  assert.equal(invoice.invoiceNumber, '00123456789012345678');
  assert.equal(invoice.recognitionSource, 'ocr');
});

test('OCR 保留红字负数金额', async () => {
  const uploaded = await uploadPdf('scanned-red.pdf');
  const invoice = await waitForStatus(uploaded.invoiceId, 'needs_review');
  assert.equal(invoice.totalCents, -11300);
  assert.equal(invoice.taxCents, -1300);
  assert.equal(invoice.recognitionSource, 'ocr');
});

test('OCR 不可用时进入可重试失败，恢复后可重试成功', async () => {
  assert.ok(ocrRuntime, 'OCR 服务应已启动');
  await ocrRuntime.close();
  ocrRuntime = null;

  const uploaded = await uploadPdf('scanned-catering-v2.pdf');
  const failed = await waitForStatus(uploaded.invoiceId, 'failed');
  assert.equal(failed.recognitionError.code, 'ocr_unavailable');
  assert.match(failed.recognitionError.message, /OCR/);

  ocrRuntime = await startOcrService({
    port: OCR_PORT,
    langPath: resolve('ocr-service', 'tessdata'),
    cachePath: resolve('tmp', 'ocr-cache'),
    maxPages: 3,
  });

  const retry = await request(`/api/invoices/${uploaded.invoiceId}/retry`, { method: 'POST' });
  assert.equal(retry.status, 200);
  const recovered = await waitForStatus(uploaded.invoiceId, 'needs_review');
  scannedCateringV2Id = uploaded.invoiceId;
  assert.equal(recovered.invoiceNumber, '25312000000012345678');
  assert.equal(recovered.recognitionSource, 'ocr');
});

test('同票不同文件的扫描件仍会在确认时查重', async () => {
  // 两张扫描件字节不同、票号相同：分别来自前面两次上传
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
