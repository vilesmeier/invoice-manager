import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
import { hashPassword } from '../src/auth/password.ts';
import { createUserWithMembership } from '../src/auth/session.ts';
import { newId, nowIso } from '../src/util/time.ts';

let server: Server;
let db: Database;
let baseUrl = '';
let workDir = '';
let adminCookie = '';
let workspaceId = '';
let projectId = '';
let otherProjectId = '';
let consistencyProjectId = '';
let batchId = '';

const invoices = {
  a: { id: 'batch-inv-a', number: '25312000000090000001', total: 10100 },
  b: { id: 'batch-inv-b', number: '25312000000090000002', total: 20200 },
  c: { id: 'batch-inv-c', number: '25312000000090000003', total: 30300 },
  otherProject: { id: 'batch-inv-other', number: '25312000000090000004', total: 40400 },
  pending: { id: 'batch-inv-pending', number: '25312000000090000005', total: 50500 },
  alreadyReimbursed: { id: 'batch-inv-reimbursed', number: '25312000000090000006', total: 60600 },
  rollbackG: { id: 'batch-inv-rollback-g', number: '25312000000090000007', total: 70700 },
  rollbackH: { id: 'batch-inv-rollback-h', number: '25312000000090000008', total: 80800 },
  concurrentI: { id: 'batch-inv-concurrent-i', number: '25312000000090000009', total: 90900 },
  concurrentJ: { id: 'batch-inv-concurrent-j', number: '25312000000090000010', total: 100100 },
  consistencyK: { id: 'batch-inv-consistency-k', number: '25312000000090000011', total: 110000 },
  consistencyL: { id: 'batch-inv-consistency-l', number: '25312000000090000012', total: 220000 },
};

async function request(
  path: string,
  options: { method?: string; json?: unknown; cookie?: string } = {},
): Promise<{ status: number; data: any; text: string; bytes: Uint8Array }> {
  const { method = 'GET', json, cookie = adminCookie } = options;
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  let body: BodyInit | undefined;
  if (json !== undefined) {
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

async function loginCookie(email: string, password: string): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 200, `登录失败：${email}`);
  return (response.headers.getSetCookie?.() ?? []).map((raw) => raw.split(';')[0]).join('; ');
}

async function insertInvoice(
  invoice: { id: string; number: string; total: number },
  targetProjectId: string,
  overrides: { recognitionStatus?: string; reimbursementStatus?: string } = {},
): Promise<void> {
  const now = nowIso();
  await db.run(
    `INSERT INTO invoices
       (id, workspace_id, project_id, invoice_type, invoice_number, issue_date,
        seller_name, buyer_name, amount_excl_tax_cents, tax_cents, total_cents,
        recognition_status, reimbursement_status, reimbursed_amount_cents,
        reimbursement_date, arrival_date, arrived_amount_cents, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'digital_normal', ?, '2025-03-18', '批次测试销方', '批次测试购方',
             ?, 0, ?, ?, ?, ?, ?, ?, ?, 'batch-admin', ?, ?)`,
    [
      invoice.id,
      workspaceId,
      targetProjectId,
      invoice.number,
      invoice.total,
      invoice.total,
      overrides.recognitionStatus ?? 'confirmed',
      overrides.reimbursementStatus ?? 'unreimbursed',
      (overrides.reimbursementStatus ?? 'unreimbursed') === 'unreimbursed' ? null : invoice.total,
      (overrides.reimbursementStatus ?? 'unreimbursed') === 'unreimbursed' ? null : '2025-03-19',
      (overrides.reimbursementStatus ?? 'unreimbursed') === 'received' ? '2025-03-25' : null,
      (overrides.reimbursementStatus ?? 'unreimbursed') === 'received' ? invoice.total : null,
      now,
      now,
    ],
  );
}

before(async () => {
  mkdirSync(resolve('tmp'), { recursive: true });
  workDir = mkdtempSync(join(resolve('tmp'), 'batch-test-'));
  mkdirSync(join(workDir, 'files'), { recursive: true });
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_DRIVER = 'sqlite';
  process.env.AUTH_MODE = 'local';
  process.env.LOCAL_LOGIN_ENABLED = 'true';
  process.env.OCR_ENABLED = 'false';
  process.env.DATA_DIR = workDir;
  process.env.INVOICE_STORAGE_DIR = join(workDir, 'files');
  process.env.SQLITE_PATH = join(workDir, 'batch.db');
  process.env.ADMIN_EMAIL = 'batch-admin@example.com';
  process.env.ADMIN_PASSWORD = 'batch-admin-password';
  process.env.WORKSPACE_NAME = '批次测试空间';
  process.env.LOG_LEVEL = 'error';

  const config = loadConfig();
  ensureStorageDir(config);
  const opened = await openAndMigrate(config);
  db = opened.db;
  const boot = await bootstrap(db, config);
  workspaceId = boot.workspaceId;
  const queue = new RecognitionQueue(db, config);
  const app = createApp({ config, db, queue });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  adminCookie = await loginCookie('batch-admin@example.com', 'batch-admin-password');

  const project = await request('/api/projects', {
    method: 'POST',
    json: { name: '批次测试项目' },
  });
  assert.equal(project.status, 201);
  projectId = project.data.id;
  const otherProject = await request('/api/projects', {
    method: 'POST',
    json: { name: '批次其他项目' },
  });
  assert.equal(otherProject.status, 201);
  otherProjectId = otherProject.data.id;
  const consistencyProject = await request('/api/projects', {
    method: 'POST',
    json: { name: '批次一致性项目' },
  });
  assert.equal(consistencyProject.status, 201);
  consistencyProjectId = consistencyProject.data.id;

  await insertInvoice(invoices.a, projectId);
  await insertInvoice(invoices.b, projectId);
  await insertInvoice(invoices.c, projectId);
  await insertInvoice(invoices.otherProject, otherProjectId);
  await insertInvoice(invoices.pending, projectId, { recognitionStatus: 'needs_review' });
  await insertInvoice(invoices.alreadyReimbursed, projectId, { reimbursementStatus: 'reimbursed' });
  await insertInvoice(invoices.rollbackG, projectId);
  await insertInvoice(invoices.rollbackH, projectId);
  await insertInvoice(invoices.concurrentI, projectId);
  await insertInvoice(invoices.concurrentJ, projectId);
  await insertInvoice(invoices.consistencyK, consistencyProjectId);
  await insertInvoice(invoices.consistencyL, consistencyProjectId);

  const otherWorkspaceId = newId();
  await db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
    otherWorkspaceId,
    '批次隔离空间',
    nowIso(),
  ]);
  await createUserWithMembership(db, {
    email: 'batch-isolated@example.com',
    displayName: '批次隔离用户',
    passwordHash: await hashPassword('batch-isolated-password'),
    role: 'admin',
    workspaceId: otherWorkspaceId,
  });
});

after(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  await db.close();
  rmSync(workDir, { recursive: true, force: true });
});

test('创建草稿批次，默认金额与汇总正确', async () => {
  const created = await request('/api/reimbursement-batches', {
    method: 'POST',
    json: { projectId, invoiceIds: [invoices.a.id, invoices.b.id] },
  });
  assert.equal(created.status, 201, created.text);
  batchId = created.data.id;
  assert.equal(created.data.status, 'draft');
  assert.equal(created.data.summary.invoiceCount, 2);
  assert.equal(created.data.summary.plannedTotalCents, 30300);
  assert.deepEqual(
    created.data.invoices.map((item: any) => item.amountCents),
    [10100, 20200],
  );

  const list = await request(`/api/reimbursement-batches?projectId=${projectId}`);
  assert.equal(list.status, 200);
  assert.equal(list.data.total, 1);
  assert.equal(list.data.items[0].id, batchId);
});

test('草稿支持改名、加入和移除发票', async () => {
  const renamed = await request(`/api/reimbursement-batches/${batchId}`, {
    method: 'PATCH',
    json: { name: '三月差旅报销' },
  });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(renamed.data.name, '三月差旅报销');

  const added = await request(`/api/reimbursement-batches/${batchId}/invoices`, {
    method: 'POST',
    json: { invoiceIds: [invoices.c.id] },
  });
  assert.equal(added.status, 200, added.text);
  assert.equal(added.data.summary.invoiceCount, 3);
  assert.equal(added.data.summary.plannedTotalCents, 60600);

  const adjusted = await request(
    `/api/reimbursement-batches/${batchId}/invoices/${invoices.c.id}`,
    { method: 'PATCH', json: { amountCents: 30000 } },
  );
  assert.equal(adjusted.status, 200, adjusted.text);
  assert.equal(adjusted.data.summary.plannedTotalCents, 60300);
  assert.equal(
    adjusted.data.invoices.find((item: any) => item.invoiceId === invoices.c.id).amountCents,
    30000,
  );

  const removed = await request(
    `/api/reimbursement-batches/${batchId}/invoices/${invoices.c.id}`,
    { method: 'DELETE' },
  );
  assert.equal(removed.status, 200, removed.text);
  assert.equal(removed.data.summary.invoiceCount, 2);
  assert.equal(removed.data.summary.plannedTotalCents, 30300);
});

test('不符合条件的发票整批拒绝，不产生部分草稿', async () => {
  const beforeList = await request(`/api/reimbursement-batches?projectId=${projectId}`);
  const beforeTotal = beforeList.data.total;

  const mixedProject = await request('/api/reimbursement-batches', {
    method: 'POST',
    json: { projectId, invoiceIds: [invoices.a.id, invoices.otherProject.id] },
  });
  assert.equal(mixedProject.status, 400);
  assert.ok(Array.isArray(mixedProject.data.error.details.invoices));

  const unconfirmed = await request('/api/reimbursement-batches', {
    method: 'POST',
    json: { projectId, invoiceIds: [invoices.pending.id] },
  });
  assert.equal(unconfirmed.status, 400);

  const reimbursed = await request('/api/reimbursement-batches', {
    method: 'POST',
    json: { projectId, invoiceIds: [invoices.alreadyReimbursed.id] },
  });
  assert.equal(reimbursed.status, 400);

  const afterList = await request(`/api/reimbursement-batches?projectId=${projectId}`);
  assert.equal(afterList.data.total, beforeTotal);
});

test('登记报销按逐票调整后的金额写入，重复登记被拒绝', async () => {
  const registered = await request(`/api/reimbursement-batches/${batchId}/register`, {
    method: 'POST',
    json: {
      reimbursementDate: '2025-03-19',
      items: [
        { invoiceId: invoices.a.id, amountCents: 10000 },
        { invoiceId: invoices.b.id, amountCents: 20200 },
      ],
    },
  });
  assert.equal(registered.status, 200, registered.text);
  assert.equal(registered.data.status, 'registered');
  assert.equal(registered.data.reimbursementDate, '2025-03-19');
  assert.equal(registered.data.summary.registeredCents, 30200);
  assert.deepEqual(
    registered.data.invoices.map((item: any) => [
      item.invoice.invoiceNumber,
      item.invoice.reimbursementStatus,
      item.invoice.reimbursedAmountCents,
    ]),
    [
      [invoices.a.number, 'reimbursed', 10000],
      [invoices.b.number, 'reimbursed', 20200],
    ],
  );

  const duplicate = await request(`/api/reimbursement-batches/${batchId}/register`, {
    method: 'POST',
    json: { reimbursementDate: '2025-03-19', items: [] },
  });
  assert.equal(duplicate.status, 409);
  const detail = await request(`/api/reimbursement-batches/${batchId}`);
  assert.equal(detail.data.summary.registeredCents, 30200);
});

test('登记后清单锁定，CSV 可下载且跨工作空间不可见', async () => {
  const rename = await request(`/api/reimbursement-batches/${batchId}`, {
    method: 'PATCH',
    json: { name: '不应被修改' },
  });
  assert.equal(rename.status, 409);
  const add = await request(`/api/reimbursement-batches/${batchId}/invoices`, {
    method: 'POST',
    json: { invoiceIds: [invoices.c.id] },
  });
  assert.equal(add.status, 409);
  const remove = await request(
    `/api/reimbursement-batches/${batchId}/invoices/${invoices.a.id}`,
    { method: 'DELETE' },
  );
  assert.equal(remove.status, 409);

  const csv = await request(`/api/reimbursement-batches/${batchId}/csv`);
  assert.equal(csv.status, 200, csv.text);
  assert.deepEqual([...csv.bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const text = Buffer.from(csv.bytes).toString('utf8');
  assert.ok(text.includes('发票号码'));
  assert.ok(text.includes(invoices.a.number));
  assert.ok(text.includes(invoices.b.number));
  assert.equal(text.trim().split('\r\n').length, 3);

  const isolatedCookie = await loginCookie('batch-isolated@example.com', 'batch-isolated-password');
  const crossDetail = await request(`/api/reimbursement-batches/${batchId}`, {
    cookie: isolatedCookie,
  });
  assert.equal(crossDetail.status, 404);
  const crossCsv = await request(`/api/reimbursement-batches/${batchId}/csv`, {
    cookie: isolatedCookie,
  });
  assert.equal(crossCsv.status, 404);
  const crossAdd = await request(`/api/reimbursement-batches/${batchId}/invoices`, {
    method: 'POST',
    json: { invoiceIds: [invoices.a.id] },
    cookie: isolatedCookie,
  });
  assert.equal(crossAdd.status, 404);
});

test('单票到账与纠正后，批次汇总和项目汇总一致', async () => {
  const created = await request('/api/reimbursement-batches', {
    method: 'POST',
    json: {
      projectId: consistencyProjectId,
      invoiceIds: [invoices.consistencyK.id, invoices.consistencyL.id],
      name: '一致性测试',
    },
  });
  assert.equal(created.status, 201, created.text);
  const consistencyBatchId = created.data.id;

  const registered = await request(`/api/reimbursement-batches/${consistencyBatchId}/register`, {
    method: 'POST',
    json: {
      reimbursementDate: '2025-03-19',
      items: [
        { invoiceId: invoices.consistencyK.id, amountCents: 100000 },
        { invoiceId: invoices.consistencyL.id, amountCents: 200000 },
      ],
    },
  });
  assert.equal(registered.status, 200, registered.text);

  const arrived = await request(`/api/invoices/${invoices.consistencyK.id}/reimbursement`, {
    method: 'POST',
    json: { status: 'received', arrivedAmountCents: 90000, arrivalDate: '2025-03-25' },
  });
  assert.equal(arrived.status, 200, arrived.text);

  const corrected = await request(`/api/invoices/${invoices.consistencyL.id}/reimbursement`, {
    method: 'POST',
    json: { status: 'reimbursed', reimbursedAmountCents: 210000, reimbursementDate: '2025-03-19' },
  });
  assert.equal(corrected.status, 200, corrected.text);

  const batch = await request(`/api/reimbursement-batches/${consistencyBatchId}`);
  const project = await request(`/api/projects/${consistencyProjectId}`);
  assert.equal(batch.status, 200);
  assert.equal(project.status, 200);
  assert.equal(batch.data.summary.registeredCents, 310000);
  assert.equal(batch.data.summary.pendingArrivalCents, 220000);
  assert.equal(
    batch.data.invoices.find((item: any) => item.invoiceId === invoices.consistencyK.id).invoice.reimbursementStatusLabel,
    '部分到账',
  );
  assert.equal(batch.data.summary.arrivedCents, 90000);
  assert.equal(batch.data.summary.registeredCents, project.data.summary.registeredCents);
  assert.equal(batch.data.summary.pendingArrivalCents, project.data.summary.pendingArrivalCents);
  assert.equal(batch.data.summary.arrivedCents, project.data.summary.arrivedCents);
});

test('登记时一张发票失效则整批回滚', async () => {
  const created = await request('/api/reimbursement-batches', {
    method: 'POST',
    json: {
      projectId,
      invoiceIds: [invoices.rollbackG.id, invoices.rollbackH.id],
      name: '回滚测试',
    },
  });
  assert.equal(created.status, 201, created.text);
  const rollbackBatchId = created.data.id;

  // 模拟批次创建后发票被外部流程改掉：登记事务必须重新校验并整批回滚。
  await db.run(
    "UPDATE invoices SET reimbursement_status = 'reimbursed', reimbursed_amount_cents = total_cents, reimbursement_date = '2025-03-20', updated_at = ? WHERE id = ?",
    [nowIso(), invoices.rollbackH.id],
  );

  const failed = await request(`/api/reimbursement-batches/${rollbackBatchId}/register`, {
    method: 'POST',
    json: { reimbursementDate: '2025-03-21' },
  });
  assert.equal(failed.status, 400);
  assert.ok(failed.data.error.details.invoices.some((item: any) => item.invoiceId === invoices.rollbackH.id));

  const g = await request(`/api/invoices/${invoices.rollbackG.id}`);
  assert.equal(g.data.reimbursementStatus, 'unreimbursed');
  const batch = await request(`/api/reimbursement-batches/${rollbackBatchId}`);
  assert.equal(batch.data.status, 'draft');
  assert.equal(batch.data.events.some((event: any) => event.action === 'registered'), false);

  // 恢复后再登记应成功，证明失败事务没有留下部分写入。
  await db.run(
    "UPDATE invoices SET reimbursement_status = 'unreimbursed', reimbursed_amount_cents = NULL, reimbursement_date = NULL, updated_at = ? WHERE id = ?",
    [nowIso(), invoices.rollbackH.id],
  );
  const retried = await request(`/api/reimbursement-batches/${rollbackBatchId}/register`, {
    method: 'POST',
    json: { reimbursementDate: '2025-03-21' },
  });
  assert.equal(retried.status, 200, retried.text);
  assert.equal(retried.data.summary.registeredCents, 151500);
});

test('并发登记同一批次只成功一次', async () => {
  const created = await request('/api/reimbursement-batches', {
    method: 'POST',
    json: {
      projectId,
      invoiceIds: [invoices.concurrentI.id, invoices.concurrentJ.id],
      name: '并发测试',
    },
  });
  assert.equal(created.status, 201, created.text);
  const concurrentBatchId = created.data.id;

  const responses = await Promise.all([
    request(`/api/reimbursement-batches/${concurrentBatchId}/register`, {
      method: 'POST',
      json: { reimbursementDate: '2025-03-22' },
    }),
    request(`/api/reimbursement-batches/${concurrentBatchId}/register`, {
      method: 'POST',
      json: { reimbursementDate: '2025-03-22' },
    }),
  ]);
  const ok = responses.filter((response) => response.status === 200).length;
  const conflict = responses.filter((response) => response.status === 409).length;
  assert.equal(ok, 1);
  assert.equal(conflict, 1);

  const rows = await db.all<{ status: string }>(
    'SELECT status FROM reimbursement_batches WHERE workspace_id = ? AND id = ?',
    [workspaceId, concurrentBatchId],
  );
  assert.deepEqual(rows.map((row) => row.status), ['registered']);
  const events = await db.all<{ total: number }>(
    "SELECT COUNT(*) AS total FROM reimbursement_batch_events WHERE batch_id = ? AND action = 'registered'",
    [concurrentBatchId],
  );
  assert.equal(Number(events[0].total), 1);
  const invoiceRows = await db.all<{ id: string; reimbursement_status: string }>(
    'SELECT id, reimbursement_status FROM invoices WHERE id IN (?, ?)',
    [invoices.concurrentI.id, invoices.concurrentJ.id],
  );
  assert.deepEqual(invoiceRows.map((row) => row.reimbursement_status).sort(), ['reimbursed', 'reimbursed']);
});

test('批次内发票不能删除或变更项目', async () => {
  const removeInvoice = await request(`/api/invoices/${invoices.a.id}`, { method: 'DELETE' });
  assert.equal(removeInvoice.status, 409);

  const move = await request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [invoices.a.id], projectId: otherProjectId },
  });
  assert.equal(move.status, 409);
});

test('同一发票不能进入两个批次', async () => {
  const first = await request('/api/reimbursement-batches', {
    method: 'POST',
    json: { projectId, invoiceIds: [invoices.c.id], name: '占用测试 A' },
  });
  assert.equal(first.status, 201, first.text);

  const second = await request('/api/reimbursement-batches', {
    method: 'POST',
    json: { projectId, invoiceIds: [invoices.c.id], name: '占用测试 B' },
  });
  assert.equal(second.status, 400);
  assert.ok(second.data.error.details.invoices.some((item: any) => item.invoiceId === invoices.c.id));

  const firstDetail = await request(`/api/reimbursement-batches/${first.data.id}`);
  assert.equal(firstDetail.data.summary.invoiceCount, 1);
});
