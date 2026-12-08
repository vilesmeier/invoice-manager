import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../src/config.ts';
import type { Database } from '../src/db/index.ts';
import { openAndMigrate } from '../src/db/open.ts';
import { bootstrap } from '../src/bootstrap.ts';
import { createApp } from '../src/http/app.ts';
import { RecognitionQueue, ensureStorageDir } from '../src/pdf/recognize.ts';
import { createMcpServer } from '../mcp-server/server.mjs';

let appServer: Server;
let db: Database;
let baseUrl = '';
let workDir = '';
let adminCookie = '';
let projectId = '';
let cateringId = '';
let reissuedId = '';
let hotelId = '';
let tokenA = '';
let tokenAId = '';
let mcpClientA: Client;

async function request(
  path: string,
  options: { method?: string; json?: unknown; form?: FormData; cookie?: string } = {},
): Promise<{ status: number; data: any; text: string }> {
  const { method = 'GET', json, form } = options;
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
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

async function loginAs(email: string, password: string): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 200, `登录失败：${email}`);
  return (response.headers.getSetCookie?.() ?? []).map((raw) => raw.split(';')[0]).join('; ');
}

async function uploadPdf(name: string): Promise<string> {
  const form = new FormData();
  const bytes = readFileSync(resolve('samples', name));
  form.append('files', new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), name);
  const response = await request('/api/invoices/upload', { method: 'POST', form, cookie: adminCookie });
  const invoiceId = response.data.results[0].invoiceId;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const detail = await request(`/api/invoices/${invoiceId}`, { cookie: adminCookie });
    if (detail.data.recognitionStatus === 'needs_review') return invoiceId;
    await new Promise((done) => setTimeout(done, 150));
  }
  throw new Error('识别超时');
}

async function connectMcp(token: string): Promise<Client> {
  const server = createMcpServer({ baseUrl, token });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'invoice-mcp-test-client', version: '0.0.1' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

async function callTool(client: Client, name: string, args: Record<string, unknown>): Promise<any> {
  const result = await client.callTool({ name, arguments: args });
  const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
  const text = content.find((item) => item.type === 'text')?.text ?? '';
  return JSON.parse(text);
}

before(async () => {
  mkdirSync(resolve('tmp'), { recursive: true });
  workDir = mkdtempSync(join(resolve('tmp'), 'mcp-test-'));
  mkdirSync(join(workDir, 'files'), { recursive: true });
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = join(workDir, 'mcp.db');
  process.env.DATA_DIR = workDir;
  process.env.INVOICE_STORAGE_DIR = join(workDir, 'files');
  process.env.AUTH_MODE = 'local';
  process.env.LOCAL_LOGIN_ENABLED = 'true';
  process.env.ADMIN_EMAIL = 'mcp-admin@example.com';
  process.env.ADMIN_PASSWORD = 'mcp-test-password';
  process.env.WORKSPACE_NAME = 'MCP 测试空间';
  process.env.OCR_ENABLED = 'false';
  process.env.MAIL_SCHEDULER_ENABLED = 'false';
  process.env.APP_BASE_URL = 'http://127.0.0.1:8080';
  process.env.LOG_LEVEL = 'error';

  const config = loadConfig();
  ensureStorageDir(config);
  const opened = await openAndMigrate(config);
  db = opened.db;
  await bootstrap(db, config);
  const queue = new RecognitionQueue(db, config);
  const app = createApp({ config, db, queue });
  appServer = app.listen(0, '127.0.0.1');
  await once(appServer, 'listening');
  const address = appServer.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  adminCookie = await loginAs('mcp-admin@example.com', 'mcp-test-password');

  const project = await request('/api/projects', {
    method: 'POST',
    json: { name: 'MCP 演示项目' },
    cookie: adminCookie,
  });
  projectId = project.data.id;

  cateringId = await uploadPdf('digital-normal-catering.pdf');
  hotelId = await uploadPdf('vat-electronic-normal-hotel.pdf');
  reissuedId = await uploadPdf('digital-normal-catering-reissued.pdf');
  for (const id of [cateringId, hotelId]) {
    await request(`/api/invoices/${id}/confirm`, { method: 'POST', json: {}, cookie: adminCookie });
  }
  await request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [cateringId, hotelId], projectId },
    cookie: adminCookie,
  });
  await request(`/api/invoices/${cateringId}/reimbursement`, {
    method: 'POST',
    json: { status: 'reimbursed', reimbursedAmountCents: 10600, reimbursementDate: '2025-03-19' },
    cookie: adminCookie,
  });

  const token = await request('/api/tokens', {
    method: 'POST',
    json: { name: '测试 MCP 客户端', expiresInDays: 30 },
    cookie: adminCookie,
  });
  assert.equal(token.status, 201, token.text);
  tokenA = token.data.token;
  tokenAId = token.data.id;
  mcpClientA = await connectMcp(tokenA);
});

after(async () => {
  if (mcpClientA) await mcpClientA.close().catch(() => undefined);
  if (appServer) await new Promise<void>((done) => appServer.close(() => done()));
  if (db) await db.close();
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

test('MCP 客户端可以发现五个只读工具', async () => {
  const tools = await mcpClientA.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, [
    'find_duplicates',
    'get_invoice',
    'pending_arrivals',
    'project_summary',
    'search_invoices',
  ]);
});

test('搜索支持分页且返回可在票夹打开的链接', async () => {
  const page1 = await callTool(mcpClientA, 'search_invoices', { page: 1, pageSize: 1 });
  assert.equal(page1.items.length, 1);
  assert.ok(page1.total >= 3);
  assert.match(page1.items[0].url, /\/#\/invoices\//);

  const page2 = await callTool(mcpClientA, 'search_invoices', { page: 2, pageSize: 1 });
  assert.equal(page2.items.length, 1);
  assert.notEqual(page2.items[0].id, page1.items[0].id);
});

test('详情、疑似重复、项目汇总与待到账工具可用', async () => {
  const detail = await callTool(mcpClientA, 'get_invoice', { invoiceId: cateringId });
  assert.equal(detail.invoiceNumber, '25312000000012345678');
  assert.equal(detail.totalYuan, '106.00');

  const duplicates = await callTool(mcpClientA, 'find_duplicates', { invoiceId: reissuedId });
  assert.ok(duplicates.suspects.length >= 1);
  assert.ok(duplicates.suspects.some((item: any) => item.id === cateringId));
  assert.ok(duplicates.explanation.length > 0);

  const summary = await callTool(mcpClientA, 'project_summary', { projectId });
  assert.equal(summary.invoiceCount, 2);
  assert.equal(summary.totalYuan, '424.00');
  assert.equal(summary.pendingArrivalYuan, '106.00');

  const pending = await callTool(mcpClientA, 'pending_arrivals', {});
  assert.equal(pending.count, 1);
  assert.equal(pending.pendingArrivalYuan, '106.00');
});

test('跨工作空间的凭据只能看到自己的数据', async () => {
  const { hashPassword } = await import('../src/auth/password.ts');
  const { createUserWithMembership } = await import('../src/auth/session.ts');
  const { newId, nowIso } = await import('../src/util/time.ts');
  const workspaceId = newId();
  await db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
    workspaceId,
    'MCP 隔离空间',
    nowIso(),
  ]);
  await createUserWithMembership(db, {
    email: 'mcp-other@example.com',
    displayName: '隔离管理员',
    passwordHash: await hashPassword('mcp-other-password'),
    role: 'admin',
    workspaceId,
  });
  const otherCookie = await loginAs('mcp-other@example.com', 'mcp-other-password');
  const token = await request('/api/tokens', {
    method: 'POST',
    json: { name: '隔离客户端', expiresInDays: 30 },
    cookie: otherCookie,
  });
  const otherClient = await connectMcp(token.data.token);
  try {
    const search = await callTool(otherClient, 'search_invoices', {});
    assert.equal(search.total, 0);

    await assert.rejects(
      () => callTool(otherClient, 'get_invoice', { invoiceId: cateringId }),
      /发票不存在|404/,
    );
    await assert.rejects(
      () => callTool(otherClient, 'project_summary', { projectId }),
      /项目不存在|404/,
    );
  } finally {
    await otherClient.close();
  }
});

test('撤销凭据后调用被拒绝', async () => {
  const created = await request('/api/tokens', {
    method: 'POST',
    json: { name: '待撤销', expiresInDays: 7 },
    cookie: adminCookie,
  });
  const client = await connectMcp(created.data.token);
  const before = await callTool(client, 'search_invoices', {});
  assert.ok(before.total >= 3);

  const revoked = await request(`/api/tokens/${created.data.id}`, {
    method: 'DELETE',
    cookie: adminCookie,
  });
  assert.equal(revoked.status, 200);

  await assert.rejects(() => callTool(client, 'search_invoices', {}), /凭据|401/);
  await client.close();
});

test('过期凭据无法使用', async () => {
  const { hashApiToken } = await import('../src/domain/tokens.ts');
  const { newId, nowIso } = await import('../src/util/time.ts');
  const raw = 'inv_expired_token_for_test';
  await db.run(
    `INSERT INTO api_tokens (id, workspace_id, name, token_hash, prefix, scopes, created_by, created_at, expires_at)
     VALUES (?, (SELECT id FROM workspaces LIMIT 1), '过期凭据', ?, 'inv_expire', 'read', NULL, ?, ?)`,
    [newId(), hashApiToken(raw), nowIso(), new Date(Date.now() - 1000).toISOString()],
  );
  const client = await connectMcp(raw);
  await assert.rejects(() => callTool(client, 'search_invoices', {}), /凭据|401/);
  await client.close();
});

void tokenAId;
