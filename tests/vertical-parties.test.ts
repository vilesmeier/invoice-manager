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
import { extractPdfText } from '../src/pdf/text.ts';
import { parseInvoiceText } from '../src/pdf/fields.ts';

let server: Server;
let db: Database;
let baseUrl = '';
let workDir = '';
let cookie = '';

async function request(
  path: string,
  options: { method?: string; json?: unknown; form?: FormData } = {},
): Promise<{ status: number; data: any; text: string }> {
  const { method = 'GET', json, form } = options;
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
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

async function uploadSample(name: string): Promise<string> {
  const form = new FormData();
  const bytes = readFileSync(resolve('samples', name));
  form.append('files', new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), name);
  const response = await request('/api/invoices/upload', { method: 'POST', form });
  assert.equal(response.status, 200, response.text);
  return response.data.results[0].invoiceId;
}

async function waitForStatus(invoiceId: string, status: string): Promise<any> {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const response = await request(`/api/invoices/${invoiceId}`);
    if (response.data?.recognitionStatus === status) return response.data;
    await new Promise((done) => setTimeout(done, 150));
  }
  throw new Error(`等待 ${status} 超时`);
}

before(async () => {
  mkdirSync(resolve('tmp'), { recursive: true });
  workDir = mkdtempSync(join(resolve('tmp'), 'vertical-party-test-'));
  mkdirSync(join(workDir, 'files'), { recursive: true });
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = join(workDir, 'vertical.db');
  process.env.DATA_DIR = workDir;
  process.env.INVOICE_STORAGE_DIR = join(workDir, 'files');
  process.env.AUTH_MODE = 'local';
  process.env.LOCAL_LOGIN_ENABLED = 'true';
  process.env.OCR_ENABLED = 'false';
  process.env.ADMIN_EMAIL = 'vertical-admin@example.com';
  process.env.ADMIN_PASSWORD = 'vertical-test-password';
  process.env.WORKSPACE_NAME = '竖排购销方测试空间';
  process.env.LOG_LEVEL = 'error';

  const config = loadConfig();
  ensureStorageDir(config);
  const opened = await openAndMigrate(config);
  db = opened.db;
  await bootstrap(db, config);
  const queue = new RecognitionQueue(db, config);
  const app = createApp({ config, db, queue });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'vertical-admin@example.com', password: 'vertical-test-password' }),
  });
  assert.equal(login.status, 200);
  cookie = (login.headers.getSetCookie?.() ?? []).map((raw) => raw.split(';')[0]).join('; ');
});

after(async () => {
  if (server) await new Promise<void>((done) => server.close(() => done()));
  if (db) await db.close();
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

test('竖排购销方左右双栏：双方名称与税号分别识别', async () => {
  const extracted = await extractPdfText(
    new Uint8Array(readFileSync(resolve('samples', 'vertical-party-columns.pdf'))),
  );
  const parsed = (parseInvoiceText as any)(
    extracted.lines,
    extracted.text,
    (extracted as any).fragments,
  );
  assert.equal(parsed.invoiceNumber, '25312000000099001122');
  assert.equal(parsed.issueDate, '2025-03-18');
  assert.equal(parsed.totalCents, 52100);
  assert.equal(parsed.buyerName, '北京云杉科技有限公司');
  assert.equal(parsed.sellerName, '上海青柚餐饮管理有限公司');
  assert.equal(parsed.buyerTaxId, '91110108MA01ABCD5X');
  assert.equal(parsed.sellerTaxId, '91310115MA1K4ABCDE');
  assert.notEqual(parsed.sellerName, '项目名称');
});

test('买方名称为空时只保留空值，销售方仍识别', async () => {
  const extracted = await extractPdfText(
    new Uint8Array(readFileSync(resolve('samples', 'vertical-party-buyer-empty.pdf'))),
  );
  const parsed = (parseInvoiceText as any)(
    extracted.lines,
    extracted.text,
    (extracted as any).fragments,
  );
  assert.equal(parsed.buyerName, null);
  assert.equal(parsed.sellerName, '上海青柚餐饮管理有限公司');
  assert.equal(parsed.sellerTaxId, '91310115MA1K4ABCDE');
  assert.ok(parsed.missing.includes('buyerName'));
});

test('竖排样票上传后进入待核对，重新识别保留人工核对值', async () => {
  const invoiceId = await uploadSample('vertical-party-columns.pdf');
  const uploaded = await waitForStatus(invoiceId, 'needs_review');
  assert.equal(uploaded.buyerName, '北京云杉科技有限公司');
  assert.equal(uploaded.sellerName, '上海青柚餐饮管理有限公司');
  assert.equal(uploaded.fieldSources.buyerName, 'text_layer');
  assert.equal(uploaded.fieldSources.sellerName, 'text_layer');

  const patched = await request(`/api/invoices/${invoiceId}`, {
    method: 'PATCH',
    json: { buyerName: '人工核对购买方' },
  });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.data.fieldSources.buyerName, 'manual');

  const retry = await request(`/api/invoices/${invoiceId}/retry`, { method: 'POST' });
  assert.equal(retry.status, 200, retry.text);
  const again = await waitForStatus(invoiceId, 'needs_review');
  assert.equal(again.buyerName, '人工核对购买方');
  assert.equal(again.sellerName, '上海青柚餐饮管理有限公司');
  assert.equal(again.fieldSources.buyerName, 'manual');

  const confirmed = await request(`/api/invoices/${invoiceId}/confirm`, { method: 'POST', json: {} });
  assert.equal(confirmed.status, 200, confirmed.text);
});
