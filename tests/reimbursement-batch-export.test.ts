import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
let batchId = '';

const sampleFiles = [
  'vertical-party-columns.pdf',
  'vertical-party-buyer-empty.pdf',
  'digital-normal-catering.pdf',
];
const invoices = [
  { id: 'export-inv-a', number: '00123456789012345678', total: 10100, amount: 10000, file: '发票一.pdf' },
  { id: 'export-inv-b', number: '25312000000077000002', total: 20200, amount: 20000, file: '发票二.pdf' },
  { id: 'export-inv-c', number: '25312000000077000003', total: 30300, amount: 30000, file: '发票三.pdf' },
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

async function request(
  path: string,
  options: { method?: string; json?: unknown; cookie?: string } = {},
): Promise<{ status: number; data: any; text: string; bytes: Buffer; headers: Headers }> {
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
  return { status: response.status, data, text, bytes, headers: response.headers };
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

before(async () => {
  mkdirSync(resolve('tmp'), { recursive: true });
  workDir = mkdtempSync(join(resolve('tmp'), 'batch-export-test-'));
  mkdirSync(join(workDir, 'files'), { recursive: true });
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_DRIVER = 'sqlite';
  process.env.AUTH_MODE = 'local';
  process.env.LOCAL_LOGIN_ENABLED = 'true';
  process.env.OCR_ENABLED = 'false';
  process.env.DATA_DIR = workDir;
  process.env.INVOICE_STORAGE_DIR = join(workDir, 'files');
  process.env.SQLITE_PATH = join(workDir, 'export.db');
  process.env.ADMIN_EMAIL = 'export-admin@example.com';
  process.env.ADMIN_PASSWORD = 'export-admin-password';
  process.env.WORKSPACE_NAME = '财务交付包测试空间';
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
  adminCookie = await loginCookie('export-admin@example.com', 'export-admin-password');

  const project = await request('/api/projects', {
    method: 'POST',
    json: { name: '财务交付项目' },
  });
  assert.equal(project.status, 201, project.text);
  projectId = project.data.id;

  for (const [index, invoice] of invoices.entries()) {
    const sample = readFileSync(resolve('samples', sampleFiles[index]!));
    const fileId = `export-file-${index + 1}`;
    const storagePath = join(workspaceId, '2025', `${fileId}.pdf`);
    const absolute = join(workDir, 'files', storagePath);
    mkdirSync(join(absolute, '..'), { recursive: true });
    writeFileSync(absolute, sample);
    const sha256 = createHash('sha256').update(sample).digest('hex');
    const now = nowIso();
    await db.run(
      `INSERT INTO invoice_files
         (id, workspace_id, invoice_id, original_name, storage_path, sha256, size_bytes,
          page_count, mime_type, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'application/pdf', 'export-admin', ?)`,
      [fileId, workspaceId, invoice.id, invoice.file, storagePath, sha256, sample.length, now],
    );
    await db.run(
      `INSERT INTO invoices
         (id, workspace_id, project_id, file_id, invoice_type, invoice_number, issue_date,
          seller_name, buyer_name, amount_excl_tax_cents, tax_cents, total_cents,
          recognition_status, reimbursement_status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'digital_normal', ?, '2025-03-18', '财务交付测试销方',
               '财务交付测试购方', ?, 0, ?, 'confirmed', 'unreimbursed', 'export-admin', ?, ?)`,
      [invoice.id, workspaceId, projectId, fileId, invoice.number, invoice.total, invoice.total, now, now],
    );
  }

  const created = await request('/api/reimbursement-batches', {
    method: 'POST',
    json: {
      projectId,
      name: '三张票财务交付批次',
      invoiceIds: invoices.map((invoice) => invoice.id),
    },
  });
  assert.equal(created.status, 201, created.text);
  batchId = created.data.id;
  const registered = await request(`/api/reimbursement-batches/${batchId}/register`, {
    method: 'POST',
    json: {
      reimbursementDate: '2025-03-20',
      items: invoices.map((invoice) => ({ invoiceId: invoice.id, amountCents: invoice.amount })),
    },
  });
  assert.equal(registered.status, 200, registered.text);

  const otherWorkspaceId = newId();
  await db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
    otherWorkspaceId,
    '财务交付隔离空间',
    nowIso(),
  ]);
  await createUserWithMembership(db, {
    email: 'export-isolated@example.com',
    displayName: '财务交付隔离用户',
    passwordHash: await hashPassword('export-isolated-password'),
    role: 'admin',
    workspaceId: otherWorkspaceId,
  });
  otherCookie = await loginCookie('export-isolated@example.com', 'export-isolated-password');
});

after(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  await db.close();
  rmSync(workDir, { recursive: true, force: true });
});

test('财务交付包 XLSX 汇总/逐票金额与原件 ZIP 一一对应', async () => {
  const response = await request(`/api/reimbursement-batches/${batchId}/export`);
  assert.equal(response.status, 200, response.text);
  assert.match(response.headers.get('content-type') ?? '', /application\/zip/);
  const entries = readZip(response.bytes);
  const xlsxName = [...entries.keys()].find((name) => name.endsWith('.xlsx'));
  assert.ok(xlsxName, '交付包缺少 XLSX');
  const xlsx = readZip(entries.get(xlsxName)!);
  const sheet1 = xlsx.get('xl/worksheets/sheet1.xml')?.toString('utf8') ?? '';
  const sheet2 = xlsx.get('xl/worksheets/sheet2.xml')?.toString('utf8') ?? '';
  assert.match(sheet1, /三张票财务交付批次/);
  assert.match(sheet1, /财务交付测试空间|财务交付项目/);
  assert.match(sheet1, /导出时间/);
  assert.match(sheet1, /操作人/);
  assert.match(sheet1, /版本/);
  assert.ok(sheet1.includes('<v>606</v>'), 'XLSX 票面合计应为 606.00');
  assert.ok(sheet1.includes('<v>600</v>'), 'XLSX 登记报销合计应为 600.00');
  for (const invoice of invoices) {
    assert.ok(sheet2.includes(invoice.number), `XLSX 缺少票号 ${invoice.number}`);
    assert.ok(sheet2.includes(`>${invoice.amount / 100}<`), `XLSX 缺少报销金额 ${invoice.amount}`);
  }
  assert.match(sheet2, /到账状态/);

  const originals = [...entries.keys()].filter((name) => name.startsWith('原件/'));
  assert.equal(originals.length, 3);
  for (const [index, invoice] of invoices.entries()) {
    const name = originals.find((entry) => entry.startsWith(`原件/${String(index + 1).padStart(2, '0')}-`));
    assert.ok(name, `缺少第 ${index + 1} 张原件`);
    const expected = readFileSync(resolve('samples', sampleFiles[index]!));
    assert.deepEqual(entries.get(name!), expected);
  }
  const readme = entries.get('导出说明.txt')?.toString('utf8') ?? '';
  assert.match(readme, /三张票财务交付批次/);
  assert.match(readme, /导出时间/);
  assert.match(readme, /操作人/);

  const xlsxOnly = await request(`/api/reimbursement-batches/${batchId}/export.xlsx`);
  assert.equal(xlsxOnly.status, 200);
  assert.match(xlsxOnly.headers.get('content-type') ?? '', /spreadsheetml/);
  const originalsOnly = await request(`/api/reimbursement-batches/${batchId}/originals.zip`);
  assert.equal(originalsOnly.status, 200);
  const originalEntries = readZip(originalsOnly.bytes);
  assert.equal([...originalEntries.keys()].filter((name) => name.startsWith('原件/')).length, 3);
});

test('缺失原件在导出说明和 XLSX 中明确列出', async () => {
  const missing = invoices[2]!;
  const fileRow = await db.get<{ storage_path: string }>(
    'SELECT storage_path FROM invoice_files WHERE workspace_id = ? AND invoice_id = ?',
    [workspaceId, missing.id],
  );
  assert.ok(fileRow);
  rmSync(join(workDir, 'files', fileRow!.storage_path));

  const response = await request(`/api/reimbursement-batches/${batchId}/export`);
  assert.equal(response.status, 200, response.text);
  const entries = readZip(response.bytes);
  assert.equal([...entries.keys()].filter((name) => name.startsWith('原件/')).length, 2);
  const readme = entries.get('导出说明.txt')?.toString('utf8') ?? '';
  assert.match(readme, /缺失原件/);
  assert.match(readme, new RegExp(missing.number));
  const xlsxName = [...entries.keys()].find((name) => name.endsWith('.xlsx'));
  assert.ok(xlsxName);
  const xlsxData = entries.get(xlsxName);
  assert.ok(xlsxData);
  const xlsx = readZip(xlsxData);
  const sheet1 = xlsx.get('xl/worksheets/sheet1.xml')?.toString('utf8') ?? '';
  assert.match(sheet1, /缺失原件/);
  assert.match(sheet1, new RegExp(missing.number));
});

test('跨工作空间下载财务交付包被拒绝', async () => {
  const response = await request(`/api/reimbursement-batches/${batchId}/export`, {
    cookie: otherCookie,
  });
  assert.equal(response.status, 404);
});

test('草稿批次不能导出财务交付包', async () => {
  const now = nowIso();
  await db.run(
    `INSERT INTO invoices
       (id, workspace_id, project_id, invoice_type, invoice_number, issue_date,
        seller_name, buyer_name, amount_excl_tax_cents, tax_cents, total_cents,
        recognition_status, reimbursement_status, created_by, created_at, updated_at)
     VALUES ('export-inv-draft', ?, ?, 'digital_normal', '25312000000077000004', '2025-03-18',
             '财务交付测试销方', '财务交付测试购方', 40400, 0, 40400,
             'confirmed', 'unreimbursed', 'export-admin', ?, ?)`,
    [workspaceId, projectId, now, now],
  );
  const draft = await request('/api/reimbursement-batches', {
    method: 'POST',
    json: { projectId, name: '草稿导出测试', invoiceIds: ['export-inv-draft'] },
  });
  assert.equal(draft.status, 201, draft.text);
  const response = await request(`/api/reimbursement-batches/${draft.data.id}/export`);
  assert.equal(response.status, 400);
});
