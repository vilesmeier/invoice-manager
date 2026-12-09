import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { loadConfig } from '../src/config.ts';
import type { Database } from '../src/db/index.ts';
import { openAndMigrate } from '../src/db/open.ts';
import { bootstrap } from '../src/bootstrap.ts';
import { createApp } from '../src/http/app.ts';
import { RecognitionQueue, ensureStorageDir } from '../src/pdf/recognize.ts';

/**
 * 真实 PostgreSQL 集成测试。
 *
 * 默认连接本机 PostgreSQL（npm run pg:serve 或 docker compose -f docker-compose.postgres.yml up -d）。
 * 可用 PG_TEST_ADMIN_URL 覆盖，例如：
 *   postgres://postgres:postgres@127.0.0.1:5432/postgres
 */
const ADMIN_URL =
  process.env.PG_TEST_ADMIN_URL ?? 'postgres://postgres@127.0.0.1:55432/postgres';
const databaseName = process.env.PG_TEST_DATABASE ?? 'invoice_test_runner';
const databaseUrl = ADMIN_URL.replace(/\/[^/]*$/, `/${databaseName}`);

let server: Server;
let db: Database;
let baseUrl = '';
let workDir = '';
let adminCookie = '';
let projectId = '';
let batchId = '';
let cateringId = '';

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

async function login(email: string, password: string): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 200, `登录失败：${email}`);
  return (response.headers.getSetCookie?.() ?? []).map((raw) => raw.split(';')[0]).join('; ');
}

async function uploadPdf(name: string, cookie: string): Promise<{ status: string; invoiceId: string }> {
  const form = new FormData();
  const bytes = readFileSync(resolve('samples', name));
  form.append('files', new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), name);
  const response = await request('/api/invoices/upload', { method: 'POST', form, cookie });
  const first = response.data.results[0];
  return { status: first.status, invoiceId: first.invoiceId ?? '' };
}

async function waitForStatus(invoiceId: string, status: string, cookie: string): Promise<any> {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const response = await request(`/api/invoices/${invoiceId}`, { cookie });
    if (response.data?.recognitionStatus === status) return response.data;
    await new Promise((done) => setTimeout(done, 150));
  }
  throw new Error(`等待 ${status} 超时`);
}

before(async () => {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName]);
    if (existing.rowCount === 0) {
      await admin.query(`CREATE DATABASE "${databaseName}"`);
    }
  } finally {
    await admin.end();
  }

  // 每次运行重置 schema，避免依赖 DROP DATABASE（其检查点信号在某些受限环境中不可用）
  const reset = new pg.Client({ connectionString: databaseUrl });
  await reset.connect();
  try {
    await reset.query('DROP SCHEMA public CASCADE');
    await reset.query('CREATE SCHEMA public');
  } finally {
    await reset.end();
  }

  mkdirSync(resolve('tmp'), { recursive: true });
  workDir = mkdtempSync(join(resolve('tmp'), 'pg-test-'));
  mkdirSync(join(workDir, 'files'), { recursive: true });
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_DRIVER = 'postgres';
  process.env.DATABASE_URL = databaseUrl;
  process.env.AUTH_MODE = 'local';
  process.env.LOCAL_LOGIN_ENABLED = 'true';
  process.env.OCR_ENABLED = 'false';
  process.env.DATA_DIR = workDir;
  process.env.INVOICE_STORAGE_DIR = join(workDir, 'files');
  process.env.ADMIN_EMAIL = 'pg-admin@example.com';
  process.env.ADMIN_PASSWORD = 'pg-test-password';
  process.env.WORKSPACE_NAME = 'PostgreSQL 测试空间';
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
  // 测试库保留为固定名称，下次运行前重置 schema；如需彻底清理：
  //   psql -c 'DROP DATABASE invoice_test_runner WITH (FORCE)'
});

test('PostgreSQL 迁移已应用且表结构可用', async () => {
  const tables = await db.all<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
  );
  const names = tables.map((row) => row.table_name);
  for (const expected of ['invoices', 'projects', 'workspace_members', 'invoice_events', 'schema_migrations', 'reimbursement_batches', 'reimbursement_batch_arrivals', 'reimbursement_batch_arrival_allocations']) {
    assert.ok(names.includes(expected), `缺少表 ${expected}`);
  }
  const applied = await db.all<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name');
  assert.deepEqual(applied.map((row) => row.name), [
    '0001_init.sql',
    '0002_oidc.sql',
    '0003_phase3.sql',
    '0004_reimbursement_batches.sql',
    '0005_batch_arrivals.sql',
  ]);
});

test('登录与工作空间上下文', async () => {
  adminCookie = await login('pg-admin@example.com', 'pg-test-password');
  const me = await request('/api/auth/me', { cookie: adminCookie });
  assert.equal(me.status, 200);
  assert.equal(me.data.workspace.name, 'PostgreSQL 测试空间');
});

test('金额整数分、票号前导零与日期在 PG 上保持一致', async () => {
  const uploaded = await uploadPdf('digital-normal-catering.pdf', adminCookie);
  assert.equal(uploaded.status, 'accepted');
  cateringId = uploaded.invoiceId;
  const invoice = await waitForStatus(cateringId, 'needs_review', adminCookie);
  assert.equal(invoice.invoiceNumber, '25312000000012345678');
  assert.equal(invoice.issueDate, '2025-03-18');
  assert.equal(invoice.amountExclTaxCents, 10000);
  assert.equal(invoice.taxCents, 600);
  assert.equal(invoice.totalCents, 10600);
  // 直接查库确认 PG 中的类型与值
  const row = await db.get<{ total_cents: number; invoice_number: string }>(
    'SELECT total_cents, invoice_number FROM invoices WHERE id = ?',
    [cateringId],
  );
  assert.equal(typeof row?.total_cents, 'number');
  assert.equal(row?.total_cents, 10600);
  assert.equal(row?.invoice_number, '25312000000012345678');
});

test('PG 唯一索引阻止同票号重复确认', async () => {
  const confirm = await request(`/api/invoices/${cateringId}/confirm`, {
    method: 'POST',
    json: {},
    cookie: adminCookie,
  });
  assert.equal(confirm.status, 200);

  const reissued = await uploadPdf('digital-normal-catering-reissued.pdf', adminCookie);
  await waitForStatus(reissued.invoiceId, 'needs_review', adminCookie);
  const duplicate = await request(`/api/invoices/${reissued.invoiceId}/confirm`, {
    method: 'POST',
    json: {},
    cookie: adminCookie,
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.error.details.existingInvoiceId, cateringId);
});

test('PG 并发确认同一票号只会成功一次', async () => {
  const [a, b] = await Promise.all([
    uploadPdf('duplicate-race-a.pdf', adminCookie),
    uploadPdf('duplicate-race-b.pdf', adminCookie),
  ]);
  await waitForStatus(a.invoiceId, 'needs_review', adminCookie);
  await waitForStatus(b.invoiceId, 'needs_review', adminCookie);

  const results = await Promise.all(
    [a.invoiceId, b.invoiceId].map((id) =>
      request(`/api/invoices/${id}/confirm`, { method: 'POST', json: {}, cookie: adminCookie }),
    ),
  );
  const ok = results.filter((item) => item.status === 200).length;
  const conflict = results.filter((item) => item.status === 409).length;
  assert.equal(ok, 1, '应只有一次成功');
  assert.equal(conflict, 1, '应有一次冲突');

  const row = await db.get<{ total: string }>(
    "SELECT COUNT(*) AS total FROM invoices WHERE dedup_key = 'DT:25312000000077778888'",
  );
  assert.equal(Number(row?.total), 1);
});

test('项目汇总四类金额与 SQLite 结果一致', async () => {
  const created = await request('/api/projects', {
    method: 'POST',
    json: { name: 'PG 汇总项目' },
    cookie: adminCookie,
  });
  assert.equal(created.status, 201);
  projectId = created.data.id;

  const hotel = await uploadPdf('vat-electronic-normal-hotel.pdf', adminCookie);
  await waitForStatus(hotel.invoiceId, 'needs_review', adminCookie);
  await request(`/api/invoices/${hotel.invoiceId}/confirm`, { method: 'POST', json: {}, cookie: adminCookie });

  const red = await uploadPdf('digital-special-red.pdf', adminCookie);
  await waitForStatus(red.invoiceId, 'needs_review', adminCookie);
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
  const summary = detail.data.summary;
  assert.equal(summary.invoiceCount, 3);
  assert.equal(summary.totalCents, 31100);
  assert.equal(summary.registeredCents, 42400);
  assert.equal(summary.pendingArrivalCents, 31800);
  assert.equal(summary.arrivedCents, 10600);

  const redDetail = await request(`/api/invoices/${red.invoiceId}`, { cookie: adminCookie });
  assert.equal(redDetail.data.totalCents, -11300);
});

test('PG 报销批次登记、并发安全与 CSV', async () => {
  const createdProject = await request('/api/projects', {
    method: 'POST',
    json: { name: 'PG 批次项目' },
    cookie: adminCookie,
  });
  assert.equal(createdProject.status, 201);
  const batchProjectId = createdProject.data.id;
  const projectRow = await db.get<{ workspace_id: string }>(
    'SELECT workspace_id FROM projects WHERE id = ?',
    [batchProjectId],
  );
  assert.ok(projectRow?.workspace_id);

  const now = new Date().toISOString();
  const batchInvoices = [
    ['pg-batch-a', '25312000000091000001', 10600],
    ['pg-batch-b', '25312000000091000002', 31800],
  ];
  for (const [id, number, total] of batchInvoices) {
    await db.run(
      `INSERT INTO invoices
         (id, workspace_id, project_id, invoice_type, invoice_number, issue_date,
          seller_name, buyer_name, amount_excl_tax_cents, tax_cents, total_cents,
          recognition_status, reimbursement_status, created_at, updated_at)
       VALUES (?, ?, ?, 'digital_normal', ?, '2025-03-18', 'PG 批次销方', 'PG 批次购方',
               ?, 0, ?, 'confirmed', 'unreimbursed', ?, ?)`,
      [id, projectRow.workspace_id, batchProjectId, number, total, total, now, now],
    );
  }

  const created = await request('/api/reimbursement-batches', {
    method: 'POST',
    json: {
      projectId: batchProjectId,
      invoiceIds: batchInvoices.map(([id]) => id),
      name: 'PG 并发批次',
    },
    cookie: adminCookie,
  });
  assert.equal(created.status, 201, created.text);
  batchId = created.data.id;

  const responses = await Promise.all([
    request(`/api/reimbursement-batches/${batchId}/register`, {
      method: 'POST',
      json: { reimbursementDate: '2025-03-22' },
      cookie: adminCookie,
    }),
    request(`/api/reimbursement-batches/${batchId}/register`, {
      method: 'POST',
      json: { reimbursementDate: '2025-03-22' },
      cookie: adminCookie,
    }),
  ]);
  assert.equal(responses.filter((response) => response.status === 200).length, 1);
  assert.equal(responses.filter((response) => response.status === 409).length, 1);

  const detail = await request(`/api/reimbursement-batches/${batchId}`, { cookie: adminCookie });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.status, 'registered');
  assert.equal(detail.data.summary.registeredCents, 42400);
  const eventRows = await db.all<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM reimbursement_batch_events WHERE batch_id = ? AND action = 'registered'`,
    [batchId],
  );
  assert.equal(Number(eventRows[0].total), 1);

  const csv = await request(`/api/reimbursement-batches/${batchId}/csv`, { cookie: adminCookie });
  assert.equal(csv.status, 200);
  assert.deepEqual([...csv.bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(Buffer.from(csv.bytes).toString('utf8').trim().split('\r\n').length, 3);
});

test('PG 上 CSV 导出与跨工作空间隔离保持原规则', async () => {
  const csv = await request(`/api/invoices/export.csv?projectId=${projectId}`, { cookie: adminCookie });
  assert.equal(csv.status, 200);
  assert.deepEqual([...csv.bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const text = Buffer.from(csv.bytes).toString('utf8');
  assert.ok(text.includes('25312000000012345678'));
  assert.equal(text.trim().split('\r\n').length, 4);

  const otherWorkspaceId = `ws-${Date.now()}`;
  await db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
    otherWorkspaceId,
    'PG 隔离空间',
    new Date().toISOString(),
  ]);
  const { hashPassword } = await import('../src/auth/password.ts');
  const { createUserWithMembership } = await import('../src/auth/session.ts');
  await createUserWithMembership(db, {
    email: 'pg-isolated@example.com',
    displayName: 'PG 隔离用户',
    passwordHash: await hashPassword('pg-isolated-password'),
    role: 'admin',
    workspaceId: otherWorkspaceId,
  });
  const isolatedCookie = await login('pg-isolated@example.com', 'pg-isolated-password');
  const invoice = await request(`/api/invoices/${cateringId}`, { cookie: isolatedCookie });
  assert.equal(invoice.status, 404);
  const original = await request(`/api/invoices/${cateringId}/original`, { cookie: isolatedCookie });
  assert.equal(original.status, 404);
  const list = await request('/api/invoices', { cookie: isolatedCookie });
  assert.equal(list.data.total, 0);
  const batch = await request(`/api/reimbursement-batches/${batchId}`, { cookie: isolatedCookie });
  assert.equal(batch.status, 404);
  const batchCsv = await request(`/api/reimbursement-batches/${batchId}/csv`, { cookie: isolatedCookie });
  assert.equal(batchCsv.status, 404);
});

test('PG 批次分次到账、剩余金额与重复提交', async () => {
  const first = await request(`/api/reimbursement-batches/${batchId}/arrivals`, {
    method: 'POST',
    json: {
      receivedDate: '2025-03-25',
      amountCents: 10000,
      transactionRef: 'PG-BANK-1',
      idempotencyKey: 'pg-arrival-1',
      allocations: [
        { invoiceId: 'pg-batch-a', amountCents: 5000 },
        { invoiceId: 'pg-batch-b', amountCents: 5000 },
      ],
    },
    cookie: adminCookie,
  });
  assert.equal(first.status, 201, first.text);
  assert.equal(first.data.summary.registeredCents, 42400);
  assert.equal(first.data.summary.arrivedCents, 10000);
  assert.equal(first.data.summary.pendingArrivalCents, 32400);
  assert.equal(first.data.arrivals.length, 1);

  const duplicate = await request(`/api/reimbursement-batches/${batchId}/arrivals`, {
    method: 'POST',
    json: {
      receivedDate: '2025-03-25',
      amountCents: 10000,
      transactionRef: 'PG-BANK-1',
      idempotencyKey: 'pg-arrival-1',
      allocations: [
        { invoiceId: 'pg-batch-a', amountCents: 5000 },
        { invoiceId: 'pg-batch-b', amountCents: 5000 },
      ],
    },
    cookie: adminCookie,
  });
  assert.equal(duplicate.status, 409);

  const second = await request(`/api/reimbursement-batches/${batchId}/arrivals`, {
    method: 'POST',
    json: {
      receivedDate: '2025-03-26',
      amountCents: 32400,
      transactionRef: 'PG-BANK-2',
      idempotencyKey: 'pg-arrival-2',
      allocations: [
        { invoiceId: 'pg-batch-a', amountCents: 5600 },
        { invoiceId: 'pg-batch-b', amountCents: 26800 },
      ],
    },
    cookie: adminCookie,
  });
  assert.equal(second.status, 201, second.text);
  assert.equal(second.data.summary.arrivedCents, 42400);
  assert.equal(second.data.summary.pendingArrivalCents, 0);
  assert.equal(second.data.arrivals.length, 2);
});
