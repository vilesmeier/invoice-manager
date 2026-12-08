import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import PDFDocument from 'pdfkit';
import { loadConfig } from '../src/config.ts';
import type { Database } from '../src/db/index.ts';
import { openAndMigrate } from '../src/db/open.ts';
import { bootstrap } from '../src/bootstrap.ts';
import { createApp } from '../src/http/app.ts';
import { RecognitionQueue, ensureStorageDir } from '../src/pdf/recognize.ts';
import { hashPassword } from '../src/auth/password.ts';
import { createUserWithMembership } from '../src/auth/session.ts';
import { newId, nowIso } from '../src/util/time.ts';

let server: Server;
let db: Database;
let baseUrl = '';
let workDir = '';
let adminCookie = '';
let projectId = '';
let cateringId = '';

const cookies = new Map<string, string>();

async function request(
  path: string,
  options: { method?: string; json?: unknown; form?: FormData; cookie?: string } = {},
): Promise<{ status: number; data: any; text: string; bytes: Uint8Array }> {
  const { method = 'GET', json, form, cookie } = options;
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  let body: BodyInit | undefined;
  if (form) body = form;
  else if (json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const response = await fetch(baseUrl + path, { method, headers, body });
  for (const raw of response.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const index = pair.indexOf('=');
    if (index > 0) cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
  const buffer = new Uint8Array(await response.clone().arrayBuffer());
  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, data, text, bytes: buffer };
}

function cookieHeader(): string {
  return [...cookies].map(([key, value]) => `${key}=${value}`).join('; ');
}

async function uploadPdf(
  name: string,
  bytes?: Uint8Array,
): Promise<{ status: string; invoiceId: string; message?: string; data: any }> {
  const form = new FormData();
  const content = bytes ?? new Uint8Array(readFileSync(resolve('samples', name)));
  form.append('files', new Blob([content as unknown as BlobPart], { type: 'application/pdf' }), name);
  const response = await request('/api/invoices/upload', { method: 'POST', form, cookie: cookieHeader() });
  const first = response.data.results[0];
  return { status: first.status, invoiceId: first.invoiceId ?? '', message: first.message, data: response.data };
}

async function waitForStatus(invoiceId: string, status: string): Promise<any> {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const response = await request(`/api/invoices/${invoiceId}`, { cookie: cookieHeader() });
    if (response.data?.recognitionStatus === status) return response.data;
    await new Promise((done) => setTimeout(done, 150));
  }
  throw new Error(`等待 ${status} 超时`);
}

before(async () => {
  mkdirSync(resolve('tmp'), { recursive: true });
  workDir = mkdtempSync(join(resolve('tmp'), 'api-test-'));
  mkdirSync(join(workDir, 'files'), { recursive: true });
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_DRIVER = 'sqlite';
  process.env.AUTH_MODE = 'local';
  process.env.LOCAL_LOGIN_ENABLED = 'true';
  process.env.OCR_ENABLED = 'false';
  process.env.DATA_DIR = workDir;
  process.env.INVOICE_STORAGE_DIR = join(workDir, 'files');
  process.env.SQLITE_PATH = join(workDir, 'test.db');
  process.env.ADMIN_EMAIL = 'api-test@example.com';
  process.env.ADMIN_PASSWORD = 'api-test-password';
  process.env.WORKSPACE_NAME = '接口测试空间';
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
});

after(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  await db.close();
  rmSync(workDir, { recursive: true, force: true });
});

test('未登录访问 API 返回 401', async () => {
  const response = await request('/api/invoices');
  assert.equal(response.status, 401);
});

test('登录后可以访问工作空间信息', async () => {
  const login = await request('/api/auth/login', {
    method: 'POST',
    json: { email: 'api-test@example.com', password: 'api-test-password' },
  });
  assert.equal(login.status, 200);
  adminCookie = cookieHeader();
  assert.ok(adminCookie.includes('invoice_sid'));

  const me = await request('/api/auth/me', { cookie: adminCookie });
  assert.equal(me.status, 200);
  assert.equal(me.data.workspace.name, '接口测试空间');
  assert.equal(me.data.user.role, 'admin');
});

test('上传合成 PDF 后自动识别票号与金额', async () => {
  const uploaded = await uploadPdf('digital-normal-catering.pdf');
  assert.equal(uploaded.status, 'accepted');
  cateringId = uploaded.invoiceId;
  const invoice = await waitForStatus(cateringId, 'needs_review');
  assert.equal(invoice.invoiceNumber, '25312000000012345678');
  assert.equal(invoice.issueDate, '2025-03-18');
  assert.equal(invoice.totalCents, 10600);
  assert.equal(invoice.recognitionSource, 'text_layer');
  assert.equal(invoice.items.length, 2);
});

test('确认入账并由唯一索引阻止同票号重复', async () => {
  const confirm = await request(`/api/invoices/${cateringId}/confirm`, {
    method: 'POST',
    json: {},
    cookie: adminCookie,
  });
  assert.equal(confirm.status, 200);
  assert.equal(confirm.data.recognitionStatus, 'confirmed');

  const rotated = await uploadPdf('digital-normal-catering-reissued.pdf');
  await waitForStatus(rotated.invoiceId, 'needs_review');
  const duplicate = await request(`/api/invoices/${rotated.invoiceId}/confirm`, {
    method: 'POST',
    json: {},
    cookie: adminCookie,
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.error.details.existingInvoiceId, cateringId);
});

test('相同文件（改名）按 SHA-256 判定重复', async () => {
  const again = await uploadPdf('digital-normal-catering-copy.pdf');
  assert.equal(again.status, 'duplicate');
  assert.equal(again.data.results[0].existingInvoiceId, cateringId);
});
test('项目汇总按状态区分已登记、待到账与实际到账', async () => {
  const created = await request('/api/projects', {
    method: 'POST',
    json: { name: '接口测试项目' },
    cookie: adminCookie,
  });
  assert.equal(created.status, 201);
  projectId = created.data.id;

  const hotel = await uploadPdf('vat-electronic-normal-hotel.pdf');
  await waitForStatus(hotel.invoiceId, 'needs_review');
  await request(`/api/invoices/${hotel.invoiceId}/confirm`, { method: 'POST', json: {}, cookie: adminCookie });

  const red = await uploadPdf('digital-special-red.pdf');
  await waitForStatus(red.invoiceId, 'needs_review');
  await request(`/api/invoices/${red.invoiceId}/confirm`, { method: 'POST', json: {}, cookie: adminCookie });

  await request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [cateringId, hotel.invoiceId, red.invoiceId], projectId },
    cookie: adminCookie,
  });

  await request(`/api/invoices/${cateringId}/reimbursement`, {
    method: 'POST',
    json: { status: 'reimbursed', reimbursedAmountCents: 10600, reimbursementDate: '2025-03-19' },
    cookie: adminCookie,
  });
  await request(`/api/invoices/${cateringId}/reimbursement`, {
    method: 'POST',
    json: { status: 'received', arrivedAmountCents: 10600, arrivalDate: '2025-03-26' },
    cookie: adminCookie,
  });
  await request(`/api/invoices/${hotel.invoiceId}/reimbursement`, {
    method: 'POST',
    json: { status: 'reimbursed', reimbursedAmountCents: 31800, reimbursementDate: '2025-03-20' },
    cookie: adminCookie,
  });

  const detail = await request(`/api/projects/${projectId}`, { cookie: adminCookie });
  assert.equal(detail.status, 200);
  const summary = detail.data.summary;
  assert.equal(summary.invoiceCount, 3);
  assert.equal(summary.totalCents, 31100);
  assert.equal(summary.registeredCents, 42400);
  assert.equal(summary.pendingArrivalCents, 31800);
  assert.equal(summary.arrivedCents, 10600);
});

test('扫描件识别失败后可手工录入并确认', async () => {
  const scanned = await uploadPdf('scanned-no-text.pdf');
  const failed = await waitForStatus(scanned.invoiceId, 'failed');
  assert.equal(failed.recognitionError.code, 'no_text_layer');

  const patched = await request(`/api/invoices/${scanned.invoiceId}`, {
    method: 'PATCH',
    json: {
      invoiceType: 'digital_normal',
      invoiceNumber: '25312000000055556666',
      issueDate: '2025-03-25',
      sellerName: '手工录入测试',
      totalCents: 8800,
    },
    cookie: adminCookie,
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.fieldSources.totalCents, 'manual');

  const confirmed = await request(`/api/invoices/${scanned.invoiceId}/confirm`, {
    method: 'POST',
    json: {},
    cookie: adminCookie,
  });
  assert.equal(confirmed.status, 200);
});

test('CSV 导出带 BOM 且包含当前筛选结果', async () => {
  const csv = await request(`/api/invoices/export.csv?projectId=${projectId}`, { cookie: adminCookie });
  assert.equal(csv.status, 200);
  assert.equal(csv.bytes[0], 0xef);
  assert.equal(csv.bytes[1], 0xbb);
  assert.equal(csv.bytes[2], 0xbf);
  const text = Buffer.from(csv.bytes).toString('utf8');
  assert.ok(text.includes('发票号码'));
  assert.ok(text.includes('25312000000012345678'));
  assert.equal(text.trim().split('\r\n').length, 4);
});

test('超过页数限制的 PDF 在上传阶段被拒绝', async () => {
  const doc = new PDFDocument({ size: 'A4', margin: 0 });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<Buffer>((done) => doc.on('end', () => done(Buffer.concat(chunks))));
  for (let index = 0; index < 6; index += 1) {
    if (index > 0) doc.addPage();
    doc.fontSize(12).text(`page ${index + 1}`, 40, 40);
  }
  doc.end();
  const bytes = new Uint8Array(await finished);
  const result = await uploadPdf('six-pages.pdf', bytes);
  assert.equal(result.status, 'rejected');
  assert.match(result.message ?? '', /页数/);
});

test('跨工作空间访问返回 404 且列表互相隔离', async () => {
  const otherWorkspaceId = newId();
  await db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
    otherWorkspaceId,
    '隔离空间',
    nowIso(),
  ]);
  await createUserWithMembership(db, {
    email: 'isolated@example.com',
    displayName: '隔离用户',
    passwordHash: await hashPassword('isolated-password'),
    role: 'admin',
    workspaceId: otherWorkspaceId,
  });

  const login = await request('/api/auth/login', {
    method: 'POST',
    json: { email: 'isolated@example.com', password: 'isolated-password' },
  });
  assert.equal(login.status, 200);
  const isolatedCookie = cookieHeader();

  const invoice = await request(`/api/invoices/${cateringId}`, { cookie: isolatedCookie });
  assert.equal(invoice.status, 404);
  const original = await request(`/api/invoices/${cateringId}/original`, { cookie: isolatedCookie });
  assert.equal(original.status, 404);
  const project = await request(`/api/projects/${projectId}`, { cookie: isolatedCookie });
  assert.equal(project.status, 404);
  const list = await request('/api/invoices', { cookie: isolatedCookie });
  assert.equal(list.data.total, 0);

  cookies.clear();
});
