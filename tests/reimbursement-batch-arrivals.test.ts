import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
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
let otherCookie = '';
let workspaceId = '';
let projectId = '';
let mainBatchId = '';
const mainInvoices = [
  { id: 'arrival-main-a', number: '25312000000088000001' },
  { id: 'arrival-main-b', number: '25312000000088000002' },
  { id: 'arrival-main-c', number: '25312000000088000003' },
];
const correctionInvoices = [
  { id: 'arrival-correct-a', number: '25312000000088000004' },
  { id: 'arrival-correct-b', number: '25312000000088000005' },
];
const concurrentInvoices = [
  { id: 'arrival-concurrent-a', number: '25312000000088000006' },
  { id: 'arrival-concurrent-b', number: '25312000000088000007' },
];

interface ZipEntry {
  name: string;
  data: Buffer;
}

function readZip(buffer: Buffer): Map<string, Buffer> {
  const eocd = (() => {
    for (let index = buffer.length - 22; index >= Math.max(0, buffer.length - 65557); index -= 1) {
      if (buffer.readUInt32LE(index) === 0x06054b50) return index;
    }
    throw new Error('ZIP EOCD 不存在');
  })();
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map<string, Buffer>();
  for (let index = 0; index < count; index += 1) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function xlsxXml(buffer: Buffer): { summary: string; detail: string } {
  let entries = readZip(buffer);
  if (!entries.has('xl/worksheets/sheet1.xml')) {
    const xlsxName = [...entries.keys()].find((name) => name.endsWith('.xlsx'));
    assert.ok(xlsxName);
    entries = readZip(entries.get(xlsxName)!);
  }
  return {
    summary: entries.get('xl/worksheets/sheet1.xml')?.toString('utf8') ?? '',
    detail: entries.get('xl/worksheets/sheet2.xml')?.toString('utf8') ?? '',
  };
}

async function request(
  path: string,
  options: { method?: string; json?: unknown; cookie?: string } = {},
): Promise<{ status: number; data: any; text: string; bytes: Buffer }> {
  const { method = 'GET', json, cookie = adminCookie } = options;
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  let body: BodyInit | undefined;
  if (json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const response = await fetch(baseUrl + path, { method, headers, body });
  const bytes = Buffer.from(await response.clone().arrayBuffer());
  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, data, text, bytes };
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

async function createInvoice(invoice: { id: string; number: string }, now: string): Promise<void> {
  await db.run(
    `INSERT INTO invoices
       (id, workspace_id, project_id, invoice_type, invoice_number, issue_date,
        seller_name, buyer_name, amount_excl_tax_cents, tax_cents, total_cents,
        recognition_status, reimbursement_status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'digital_normal', ?, '2025-03-18', '到账测试销方', '到账测试购方',
             10000, 0, 10000, 'confirmed', 'unreimbursed', 'arrival-admin', ?, ?)`,
    [invoice.id, workspaceId, projectId, invoice.number, now, now],
  );
}

async function createRegisteredBatch(name: string, invoiceIds: string[], amounts = invoiceIds.map(() => 10000)): Promise<string> {
  const created = await request('/api/reimbursement-batches', {
    method: 'POST',
    json: { projectId, name, invoiceIds },
  });
  assert.equal(created.status, 201, created.text);
  const batchId = created.data.id;
  const registered = await request(`/api/reimbursement-batches/${batchId}/register`, {
    method: 'POST',
    json: {
      reimbursementDate: '2025-03-20',
      items: invoiceIds.map((invoiceId, index) => ({ invoiceId, amountCents: amounts[index] })),
    },
  });
  assert.equal(registered.status, 200, registered.text);
  return batchId;
}

function arrivalBody(input: {
  amountCents: number;
  allocations: Array<{ invoiceId: string; amountCents: number }>;
  key: string;
  date?: string;
  ref?: string;
  note?: string;
}) {
  return {
    receivedDate: input.date ?? '2025-03-25',
    amountCents: input.amountCents,
    transactionRef: input.ref ?? `BANK-${input.key}`,
    note: input.note ?? '到账登记测试',
    idempotencyKey: input.key,
    allocations: input.allocations,
  };
}

before(async () => {
  mkdirSync(resolve('tmp'), { recursive: true });
  workDir = mkdtempSync(join(resolve('tmp'), 'batch-arrival-test-'));
  mkdirSync(join(workDir, 'files'), { recursive: true });
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_DRIVER = 'sqlite';
  process.env.AUTH_MODE = 'local';
  process.env.LOCAL_LOGIN_ENABLED = 'true';
  process.env.OCR_ENABLED = 'false';
  process.env.DATA_DIR = workDir;
  process.env.INVOICE_STORAGE_DIR = join(workDir, 'files');
  process.env.SQLITE_PATH = join(workDir, 'arrival.db');
  process.env.ADMIN_EMAIL = 'arrival-admin@example.com';
  process.env.ADMIN_PASSWORD = 'arrival-admin-password';
  process.env.ADMIN_NAME = '到账测试管理员';
  process.env.WORKSPACE_NAME = '到账测试空间';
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
  adminCookie = await loginCookie('arrival-admin@example.com', 'arrival-admin-password');

  const project = await request('/api/projects', {
    method: 'POST',
    json: { name: '到账测试项目' },
  });
  assert.equal(project.status, 201, project.text);
  projectId = project.data.id;
  const now = nowIso();
  for (const invoice of [...mainInvoices, ...correctionInvoices, ...concurrentInvoices]) {
    await createInvoice(invoice, now);
  }

  const otherWorkspaceId = newId();
  await db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
    otherWorkspaceId,
    '到账隔离空间',
    nowIso(),
  ]);
  await createUserWithMembership(db, {
    email: 'arrival-isolated@example.com',
    displayName: '到账隔离用户',
    passwordHash: await hashPassword('arrival-isolated-password'),
    role: 'admin',
    workspaceId: otherWorkspaceId,
  });
  otherCookie = await loginCookie('arrival-isolated@example.com', 'arrival-isolated-password');
});

after(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  await db.close();
  rmSync(workDir, { recursive: true, force: true });
});

test('三张合计 300 元：120 元后剩 180 元，第二笔 180 元结清，页面与 XLSX 一致', async () => {
  mainBatchId = await createRegisteredBatch('三张票到账批次', mainInvoices.map((invoice) => invoice.id));

  const first = await request(`/api/reimbursement-batches/${mainBatchId}/arrivals`, {
    method: 'POST',
    json: arrivalBody({
      key: 'main-1',
      amountCents: 12000,
      allocations: [
        { invoiceId: mainInvoices[0]!.id, amountCents: 6000 },
        { invoiceId: mainInvoices[1]!.id, amountCents: 6000 },
      ],
    }),
  });
  assert.equal(first.status, 201, first.text);
  assert.equal(first.data.summary.registeredCents, 30000);
  assert.equal(first.data.summary.arrivedCents, 12000);
  assert.equal(first.data.summary.pendingArrivalCents, 18000);
  assert.equal(first.data.arrivals.length, 1);
  assert.equal(first.data.arrivals[0].amountCents, 12000);
  assert.equal(first.data.arrivals[0].transactionRef, 'BANK-main-1');
  assert.equal(first.data.arrivals[0].createdBy, '到账测试管理员');
  assert.equal(first.data.arrivals[0].allocations.length, 2);
  const afterFirst = first.data.invoices.map((item: any) => [item.invoice.invoiceNumber, item.invoice.reimbursementStatus, item.invoice.reimbursementStatusLabel, item.arrivedCents]);
  assert.deepEqual(afterFirst, [
    [mainInvoices[0]!.number, 'reimbursed', '部分到账', 6000],
    [mainInvoices[1]!.number, 'reimbursed', '部分到账', 6000],
    [mainInvoices[2]!.number, 'reimbursed', '已报销（待到账）', 0],
  ]);

  const project = await request(`/api/projects/${projectId}`);
  assert.equal(project.status, 200);
  assert.equal(project.data.summary.registeredCents, 30000);
  assert.equal(project.data.summary.arrivedCents, 12000);
  assert.equal(project.data.summary.pendingArrivalCents, 18000);

  const xlsx = await request(`/api/reimbursement-batches/${mainBatchId}/export.xlsx`);
  assert.equal(xlsx.status, 200);
  const firstXml = xlsxXml(xlsx.bytes);
  assert.ok(firstXml.summary.includes('<v>120</v>'));
  assert.ok(firstXml.summary.includes('<v>180</v>'));
  assert.ok(firstXml.detail.includes('部分到账'));

  const duplicate = await request(`/api/reimbursement-batches/${mainBatchId}/arrivals`, {
    method: 'POST',
    json: arrivalBody({
      key: 'main-1',
      amountCents: 12000,
      allocations: [
        { invoiceId: mainInvoices[0]!.id, amountCents: 6000 },
        { invoiceId: mainInvoices[1]!.id, amountCents: 6000 },
      ],
    }),
  });
  assert.equal(duplicate.status, 409);
  const afterDuplicate = await request(`/api/reimbursement-batches/${mainBatchId}`);
  assert.equal(afterDuplicate.data.arrivals.length, 1);
  assert.equal(afterDuplicate.data.summary.arrivedCents, 12000);

  const second = await request(`/api/reimbursement-batches/${mainBatchId}/arrivals`, {
    method: 'POST',
    json: arrivalBody({
      key: 'main-2',
      amountCents: 18000,
      allocations: [
        { invoiceId: mainInvoices[0]!.id, amountCents: 4000 },
        { invoiceId: mainInvoices[1]!.id, amountCents: 4000 },
        { invoiceId: mainInvoices[2]!.id, amountCents: 10000 },
      ],
    }),
  });
  assert.equal(second.status, 201, second.text);
  assert.equal(second.data.summary.registeredCents, 30000);
  assert.equal(second.data.summary.arrivedCents, 30000);
  assert.equal(second.data.summary.pendingArrivalCents, 0);
  assert.deepEqual(
    second.data.invoices.map((item: any) => [item.invoice.reimbursementStatus, item.invoice.reimbursementStatusLabel, item.arrivedCents]),
    [
      ['received', '已到账', 10000],
      ['received', '已到账', 10000],
      ['received', '已到账', 10000],
    ],
  );

  const finalProject = await request(`/api/projects/${projectId}`);
  assert.equal(finalProject.data.summary.arrivedCents, 30000);
  assert.equal(finalProject.data.summary.pendingArrivalCents, 0);
  const finalXlsx = xlsxXml((await request(`/api/reimbursement-batches/${mainBatchId}/export.xlsx`)).bytes);
  assert.ok(finalXlsx.summary.includes('<v>300</v>'));
  assert.ok(!finalXlsx.summary.includes('<v>180</v>'));
  assert.ok(finalXlsx.detail.includes('已到账'));
});

test('更正与撤销保留原记录、操作人、时间和原因', async () => {
  const batchId = await createRegisteredBatch(
    '更正到账批次',
    correctionInvoices.map((invoice) => invoice.id),
  );
  const projectBaseline = await request(`/api/projects/${projectId}`);
  const first = await request(`/api/reimbursement-batches/${batchId}/arrivals`, {
    method: 'POST',
    json: arrivalBody({
      key: 'correct-1',
      amountCents: 15000,
      allocations: [
        { invoiceId: correctionInvoices[0]!.id, amountCents: 7000 },
        { invoiceId: correctionInvoices[1]!.id, amountCents: 8000 },
      ],
    }),
  });
  assert.equal(first.status, 201, first.text);
  const firstArrival = first.data.arrivals[0];

  const corrected = await request(
    `/api/reimbursement-batches/${batchId}/arrivals/${firstArrival.id}/correct`,
    {
      method: 'POST',
      json: {
        ...arrivalBody({
          key: 'correct-2',
          amountCents: 12000,
          allocations: [
            { invoiceId: correctionInvoices[0]!.id, amountCents: 6000 },
            { invoiceId: correctionInvoices[1]!.id, amountCents: 6000 },
          ],
          note: '更正后的到账',
        }),
        reason: '原金额录入错误',
      },
    },
  );
  assert.equal(corrected.status, 200, corrected.text);
  assert.equal(corrected.data.summary.arrivedCents, 12000);
  assert.equal(corrected.data.arrivals.length, 2);
  const old = corrected.data.arrivals.find((item: any) => item.id === firstArrival.id);
  const replacement = corrected.data.arrivals.find((item: any) => item.id !== firstArrival.id);
  assert.equal(old.status, 'reversed');
  assert.equal(old.reversalReason, '原金额录入错误');
  assert.equal(old.reversedBy, '到账测试管理员');
  assert.ok(old.reversedAt);
  assert.equal(replacement.replacesArrivalId, firstArrival.id);
  assert.equal(replacement.amountCents, 12000);
  assert.equal(replacement.createdBy, '到账测试管理员');

  const correctedProject = await request(`/api/projects/${projectId}`);
  assert.equal(correctedProject.data.summary.arrivedCents, projectBaseline.data.summary.arrivedCents + 12000);
  assert.equal(correctedProject.data.summary.pendingArrivalCents, projectBaseline.data.summary.pendingArrivalCents - 12000);
  const correctedXlsx = xlsxXml((await request(`/api/reimbursement-batches/${batchId}/export.xlsx`)).bytes);
  assert.ok(correctedXlsx.summary.includes('<v>120</v>'));
  assert.ok(correctedXlsx.summary.includes('<v>80</v>'));

  const reversed = await request(
    `/api/reimbursement-batches/${batchId}/arrivals/${replacement.id}/reverse`,
    {
      method: 'POST',
      json: { reason: '撤销更正，重新核对' },
    },
  );
  assert.equal(reversed.status, 200, reversed.text);
  assert.equal(reversed.data.summary.arrivedCents, 0);
  assert.equal(reversed.data.summary.pendingArrivalCents, 20000);
  assert.equal(reversed.data.arrivals.length, 2);
  assert.ok(reversed.data.arrivals.every((item: any) => item.status === 'reversed'));
  assert.ok(reversed.data.arrivals.every((item: any) => item.reversalReason));
  const reversedProject = await request(`/api/projects/${projectId}`);
  assert.equal(reversedProject.data.summary.arrivedCents, projectBaseline.data.summary.arrivedCents);
  assert.equal(reversedProject.data.summary.pendingArrivalCents, projectBaseline.data.summary.pendingArrivalCents);
});

test('并发登记不超过未到账金额', async () => {
  const batchId = await createRegisteredBatch(
    '并发到账批次',
    concurrentInvoices.map((invoice) => invoice.id),
  );
  const payload = (key: string) =>
    arrivalBody({
      key,
      amountCents: 15000,
      allocations: [
        { invoiceId: concurrentInvoices[0]!.id, amountCents: 7500 },
        { invoiceId: concurrentInvoices[1]!.id, amountCents: 7500 },
      ],
    });
  const responses = await Promise.all([
    request(`/api/reimbursement-batches/${batchId}/arrivals`, { method: 'POST', json: payload('concurrent-a') }),
    request(`/api/reimbursement-batches/${batchId}/arrivals`, { method: 'POST', json: payload('concurrent-b') }),
  ]);
  const ok = responses.filter((response) => response.status === 201);
  const failed = responses.filter((response) => response.status >= 400);
  assert.equal(ok.length, 1);
  assert.equal(failed.length, 1);
  const detail = await request(`/api/reimbursement-batches/${batchId}`);
  assert.equal(detail.data.arrivals.length, 1);
  assert.equal(detail.data.summary.arrivedCents, 15000);
  assert.equal(detail.data.summary.pendingArrivalCents, 5000);
});

test('跨工作空间登记到账被拒绝', async () => {
  const response = await request(`/api/reimbursement-batches/${mainBatchId}/arrivals`, {
    method: 'POST',
    cookie: otherCookie,
    json: arrivalBody({
      key: 'cross-1',
      amountCents: 1000,
      allocations: [{ invoiceId: mainInvoices[0]!.id, amountCents: 1000 }],
    }),
  });
  assert.equal(response.status, 404);
  const detail = await request(`/api/reimbursement-batches/${mainBatchId}`, { cookie: otherCookie });
  assert.equal(detail.status, 404);
});
