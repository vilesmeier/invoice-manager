import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { loadConfig, type AppConfig } from '../src/config.ts';
import type { Database } from '../src/db/index.ts';
import { openAndMigrate } from '../src/db/open.ts';
import { bootstrap } from '../src/bootstrap.ts';
import { createApp } from '../src/http/app.ts';
import { RecognitionQueue, ensureStorageDir } from '../src/pdf/recognize.ts';

const MODEL_PORT = 18100;

let modelServer: Server;
let modelResponses: Array<Record<string, unknown>> = [];
let appServer: Server;
let db: Database;
let config: AppConfig;
let baseUrl = '';
let workDir = '';
let adminCookie = '';
let projectId = '';
let cateringId = '';
let hotelId = '';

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
  assert.equal(response.status, 200);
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

async function withModelDisabled<T>(fn: () => Promise<T>): Promise<T> {
  const original = config.assistant.enabled;
  (config.assistant as { enabled: boolean }).enabled = false;
  try {
    return await fn();
  } finally {
    (config.assistant as { enabled: boolean }).enabled = original;
  }
}
async function ask(message: string, cookie = adminCookie): Promise<any> {
  const response = await request('/api/assistant/chat', { method: 'POST', json: { message }, cookie });
  assert.equal(response.status, 200, response.text);
  return response.data;
}

function modelReply(content: string | null, toolCalls?: Array<{ name: string; args: unknown }>): Record<string, unknown> {
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content,
          ...(toolCalls?.length
            ? {
                tool_calls: toolCalls.map((call, index) => ({
                  id: `call_${index}`,
                  type: 'function',
                  function: { name: call.name, arguments: JSON.stringify(call.args) },
                })),
              }
            : {}),
        },
      },
    ],
  };
}

before(async () => {
  modelServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const next = modelResponses.shift() ?? modelReply('（测试模型无更多脚本）');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(next));
    });
  });
  modelServer.listen(MODEL_PORT, '127.0.0.1');
  await once(modelServer, 'listening');

  mkdirSync(resolve('tmp'), { recursive: true });
  workDir = mkdtempSync(join(resolve('tmp'), 'assistant-test-'));
  mkdirSync(join(workDir, 'files'), { recursive: true });
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = join(workDir, 'assistant.db');
  process.env.DATA_DIR = workDir;
  process.env.INVOICE_STORAGE_DIR = join(workDir, 'files');
  process.env.AUTH_MODE = 'local';
  process.env.LOCAL_LOGIN_ENABLED = 'true';
  process.env.ADMIN_EMAIL = 'assistant-admin@example.com';
  process.env.ADMIN_PASSWORD = 'assistant-password';
  process.env.WORKSPACE_NAME = '助手测试空间';
  process.env.OCR_ENABLED = 'false';
  process.env.MAIL_SCHEDULER_ENABLED = 'false';
  process.env.ASSISTANT_ENABLED = 'true';
  process.env.ASSISTANT_BASE_URL = `http://127.0.0.1:${MODEL_PORT}/v1`;
  process.env.ASSISTANT_MODEL = 'fake-model';
  process.env.ASSISTANT_API_KEY = 'fake-key';
  process.env.ASSISTANT_TIMEOUT_MS = '5000';
  process.env.LOG_LEVEL = 'error';

  config = loadConfig();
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
  adminCookie = await loginAs('assistant-admin@example.com', 'assistant-password');

  const project = await request('/api/projects', {
    method: 'POST',
    json: { name: '餐饮报销' },
    cookie: adminCookie,
  });
  projectId = project.data.id;
  await request('/api/projects', { method: 'POST', json: { name: '其他项目' }, cookie: adminCookie });

  cateringId = await uploadPdf('digital-normal-catering.pdf');
  hotelId = await uploadPdf('vat-electronic-normal-hotel.pdf');
  await request(`/api/invoices/${cateringId}/confirm`, { method: 'POST', json: {}, cookie: adminCookie });
  await request(`/api/invoices/${hotelId}/confirm`, { method: 'POST', json: {}, cookie: adminCookie });
  await request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [cateringId], projectId },
    cookie: adminCookie,
  });
  await request(`/api/invoices/${cateringId}/reimbursement`, {
    method: 'POST',
    json: { status: 'reimbursed', reimbursedAmountCents: 10600, reimbursementDate: '2025-03-19' },
    cookie: adminCookie,
  });
});

after(async () => {
  if (appServer) await new Promise<void>((done) => appServer.close(() => done()));
  if (db) await db.close();
  if (modelServer) await new Promise<void>((done) => modelServer.close(() => done()));
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

test('关闭模型时助手仍可用：待到账查询由后端汇总', async () => {
  await withModelDisabled(async () => {
    const reply = await ask('现在有哪些待到账？');
    assert.equal(reply.mode, 'fallback');
    assert.match(reply.answer, /待到账 1 张/);
    assert.match(reply.answer, /106\.00/);
    assert.ok(reply.links.some((link: any) => link.type === 'invoice'));
  });
});

test('模型调用工具后给出回答，链接只来自工具结果', async () => {
  modelResponses.push(
    modelReply(null, [{ name: 'search_invoices', args: { q: '25312000000012345678' } }]),
    modelReply('已找到该发票，金额请以工具结果为准。详见 https://evil.example/fake 链接。'),
  );
  const reply = await ask('帮我找票号 25312000000012345678');
  assert.equal(reply.mode, 'model');
  assert.ok(reply.toolCalls.some((call: any) => call.name === 'search_invoices'));
  assert.ok(reply.links.length >= 1);
  assert.match(reply.links[0].url, /\/#\/invoices\//);
  assert.ok(!reply.answer.includes('evil.example'), '模型自造链接应被移除');
  assert.ok(reply.warnings.some((warning: string) => warning.includes('链接')));
});

test('未知工具与非法参数被拒绝并记录告警', async () => {
  modelResponses.push(
    modelReply(null, [{ name: 'delete_invoice', args: { invoiceId: cateringId } }]),
    modelReply(null, [{ name: 'search_invoices', args: 'not-an-object' }]),
    modelReply('已完成查询。'),
  );
  const reply = await ask('随便查一下');
  assert.equal(reply.mode, 'model');
  assert.ok(reply.warnings.some((warning: string) => warning.includes('未知工具')));
  assert.ok(reply.warnings.some((warning: string) => warning.includes('参数')));
});

test('模型不可用时回退到内置查询并提示', async () => {
  const original = config.assistant.baseUrl;
  (config.assistant as { baseUrl: string }).baseUrl = 'http://127.0.0.1:18999/v1';
  try {
    const reply = await ask('待到账金额');
    assert.equal(reply.mode, 'fallback');
    assert.ok(reply.warnings.some((warning: string) => warning.includes('模型不可用')));
  } finally {
    (config.assistant as { baseUrl: string }).baseUrl = original;
  }
});

test('归类建议只读，确认后才写入', async () => {
  const before = await request(`/api/invoices/${hotelId}`, { cookie: adminCookie });
  assert.equal(before.data.projectId, null);

  const reply = await withModelDisabled(() => ask('给 12345678 建议归类'));
  assert.equal(reply.mode, 'fallback');
  assert.ok(reply.suggestions && reply.suggestions.length >= 1, '应给出归类建议');
  assert.ok(reply.suggestions[0].reasons.length >= 1, '建议应包含依据');

  const after = await request(`/api/invoices/${hotelId}`, { cookie: adminCookie });
  assert.equal(after.data.projectId, null, '建议不应直接写入');

  // 用户确认后走现有归类接口
  const assign = await request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [hotelId], projectId },
    cookie: adminCookie,
  });
  assert.equal(assign.status, 200);
  const confirmed = await request(`/api/invoices/${hotelId}`, { cookie: adminCookie });
  assert.equal(confirmed.data.projectId, projectId);
});

test('项目与日期条件查询走同一套权限查询', async () => {
  const reply = await withModelDisabled(() => ask('餐饮报销项目 2025-03-01 至 2025-03-31 的发票'));
  assert.ok(reply.links.some((link: any) => link.type === 'invoice' || link.type === 'project'));
  assert.ok(reply.toolCalls.length >= 1);
});

test('跨工作空间提问不会泄露其他空间数据', async () => {
  const { hashPassword } = await import('../src/auth/password.ts');
  const { createUserWithMembership } = await import('../src/auth/session.ts');
  const { newId, nowIso } = await import('../src/util/time.ts');
  const workspaceId = newId();
  await db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
    workspaceId,
    '助手隔离空间',
    nowIso(),
  ]);
  await createUserWithMembership(db, {
    email: 'assistant-other@example.com',
    displayName: '隔离用户',
    passwordHash: await hashPassword('assistant-other-password'),
    role: 'admin',
    workspaceId,
  });
  const otherCookie = await loginAs('assistant-other@example.com', 'assistant-other-password');
  const reply = await withModelDisabled(() => ask('待到账金额', otherCookie));
  assert.match(reply.answer, /待到账 0 张/);
  assert.equal(reply.links.length, 0);

  const search = await withModelDisabled(() => ask('25312000000012345678', otherCookie));
  assert.match(search.answer, /没有找到/);
});
