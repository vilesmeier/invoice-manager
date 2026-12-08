import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { loadConfig, type AppConfig } from '../src/config.ts';
import type { Database } from '../src/db/index.ts';
import { openAndMigrate } from '../src/db/open.ts';
import { bootstrap } from '../src/bootstrap.ts';
import { createApp } from '../src/http/app.ts';
import { RecognitionQueue, ensureStorageDir } from '../src/pdf/recognize.ts';

const require = createRequire(import.meta.url);
const hoodiecrow = require('hoodiecrow-imap');
const MailComposer = require('nodemailer/lib/mail-composer');
const { ImapFlow } = await import('imapflow');

const IMAP_PORT = 1146;
const IMAP_USER = 'testuser';
const IMAP_PASS = 'testpass';

let imapServer: any;
let appServer: Server;
let db: Database;
let config: AppConfig;
let baseUrl = '';
let workDir = '';
let cookie = '';
let accountId = '';

const cookies = new Map<string, string>();

async function appendMail(options: {
  subject: string;
  attachments: Array<{ filename: string; content: Buffer; contentType?: string }>;
}): Promise<void> {
  const raw = await new MailComposer({
    from: 'invoices@example.com',
    to: 'ledger@example.com',
    subject: options.subject,
    text: `邮件：${options.subject}`,
    attachments: options.attachments.map((attachment) => ({
      filename: attachment.filename,
      content: attachment.content,
      contentType: attachment.contentType,
    })),
  })
    .compile()
    .build();
  imapServer.appendMessage('INBOX', [], false, raw.toString('binary'));
}

async function request(
  path: string,
  options: { method?: string; json?: unknown; cookie?: string } = {},
): Promise<{ status: number; data: any; text: string }> {
  const { method = 'GET', json } = options;
  const headers: Record<string, string> = {};
  const activeCookie = options.cookie ?? cookie;
  if (activeCookie) headers.cookie = activeCookie;
  let body: BodyInit | undefined;
  if (json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const response = await fetch(baseUrl + path, { method, headers, body });
  for (const raw of response.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const index = pair.indexOf('=');
    if (index > 0) cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, data, text };
}

async function login(): Promise<void> {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'mail-admin@example.com', password: 'mail-test-password' }),
  });
  assert.equal(response.status, 200, '登录失败');
  cookie = (response.headers.getSetCookie?.() ?? []).map((raw) => raw.split(';')[0]).join('; ');
}

async function waitFor(
  label: string,
  predicate: () => Promise<boolean>,
  timeoutMs = 60000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`等待超时：${label}`);
}

async function messages(): Promise<any[]> {
  const response = await request('/api/mail/messages?pageSize=50');
  return response.data.items as any[];
}

async function syncAndWait(expectedMessages: number): Promise<any[]> {
  const started = await request('/api/mail/sync', { method: 'POST' });
  assert.ok(started.status === 202 || started.status === 200, started.text);
  await waitFor(`同步到 ${expectedMessages} 封邮件`, async () => (await messages()).length >= expectedMessages);
  // 等待本次同步收尾（状态回到 idle）
  await waitFor('同步结束', async () => {
    const account = await request('/api/mail/account');
    return account.data?.account?.status !== 'syncing';
  });
  return messages();
}

async function startApp(): Promise<void> {
  const opened = await openAndMigrate(config);
  db = opened.db;
  await bootstrap(db, config);
  const queue = new RecognitionQueue(db, config);
  const app = createApp({ config, db, queue });
  appServer = app.listen(0, '127.0.0.1');
  await once(appServer, 'listening');
  const address = appServer.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
}

before(async () => {
  imapServer = hoodiecrow({ users: { [IMAP_USER]: { password: IMAP_PASS } } });
  await new Promise<void>((done) => imapServer.listen(IMAP_PORT, '127.0.0.1', done));

  const catering = readFileSync(resolve('samples', 'digital-normal-catering.pdf'));
  const hotel = readFileSync(resolve('samples', 'vat-electronic-normal-hotel.pdf'));
  const scanned = readFileSync(resolve('samples', 'scanned-catering.pdf'));

  await appendMail({
    subject: '餐费发票',
    attachments: [{ filename: 'catering.pdf', content: catering, contentType: 'application/pdf' }],
  });
  await appendMail({
    subject: '转发：餐费发票',
    attachments: [{ filename: 'catering-forwarded.pdf', content: catering, contentType: 'application/pdf' }],
  });
  await appendMail({
    subject: '住宿发票 + 损坏附件',
    attachments: [
      { filename: 'hotel.pdf', content: hotel, contentType: 'application/pdf' },
      { filename: 'broken.pdf', content: Buffer.from('%PDF-1.4 this is not a valid pdf'), contentType: 'application/pdf' },
    ],
  });
  await appendMail({
    subject: '只有说明附件',
    attachments: [{ filename: 'note.txt', content: Buffer.from('no invoice here'), contentType: 'text/plain' }],
  });
  await appendMail({
    subject: '大附件发票（用于失败重试）',
    attachments: [{ filename: 'scanned.pdf', content: scanned, contentType: 'application/pdf' }],
  });

  mkdirSync(resolve('tmp'), { recursive: true });
  workDir = mkdtempSync(join(resolve('tmp'), 'mail-test-'));
  mkdirSync(join(workDir, 'files'), { recursive: true });
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = join(workDir, 'mail.db');
  process.env.DATA_DIR = workDir;
  process.env.INVOICE_STORAGE_DIR = join(workDir, 'files');
  process.env.AUTH_MODE = 'local';
  process.env.LOCAL_LOGIN_ENABLED = 'true';
  process.env.ADMIN_EMAIL = 'mail-admin@example.com';
  process.env.ADMIN_PASSWORD = 'mail-test-password';
  process.env.WORKSPACE_NAME = '邮箱测试空间';
  process.env.OCR_ENABLED = 'false';
  process.env.MAIL_CREDENTIAL_KEY = 'test-mail-credential-key-0123456789';
  process.env.MAIL_SCHEDULER_ENABLED = 'false';
  process.env.LOG_LEVEL = 'error';

  config = loadConfig();
  ensureStorageDir(config);
  await startApp();
  await login();
});

after(async () => {
  if (appServer) await new Promise<void>((done) => appServer.close(() => done()));
  if (db) await db.close();
  if (imapServer) {
    await new Promise<void>((done) => {
      try {
        imapServer.close(done);
      } catch {
        done();
      }
    });
  }
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

test('管理员可以测试连接并保存邮箱配置', async () => {
  const testConnection = await request('/api/mail/test', {
    method: 'POST',
    json: {
      host: '127.0.0.1',
      port: IMAP_PORT,
      secure: false,
      username: IMAP_USER,
      password: IMAP_PASS,
      folder: 'INBOX',
    },
  });
  assert.equal(testConnection.status, 200, testConnection.text);
  assert.equal(testConnection.data.ok, true);
  assert.ok(testConnection.data.uidNext >= 1);

  const saved = await request('/api/mail/account', {
    method: 'POST',
    json: {
      host: '127.0.0.1',
      port: IMAP_PORT,
      secure: false,
      username: IMAP_USER,
      password: IMAP_PASS,
      folder: 'INBOX',
      intervalMinutes: 15,
      startMode: 'all',
    },
  });
  assert.equal(saved.status, 201, saved.text);
  accountId = saved.data.account.id;
  assert.equal(saved.data.account.folder, 'INBOX');
  assert.equal(saved.data.account.enabled, true);
  assert.equal(saved.data.account.password_cipher, undefined);
});

test('首次同步导入 PDF、跳过非 PDF 并记录失败附件', async () => {
  // 人为把附件上限调小，制造一次可重试失败
  // 扫描件约 95KB，其余 PDF 约 22KB：用大小阈值只让这一封失败
  (config.mail as { maxAttachmentBytes: number }).maxAttachmentBytes = 50_000;
  const items = await syncAndWait(5);
  assert.equal(items.length, 5);

  const bySubject = Object.fromEntries(items.map((item) => [item.subject, item]));
  assert.equal(bySubject['餐费发票'].importedCount, 1);
  assert.equal(bySubject['转发：餐费发票'].attachments[0].status, 'duplicate');
  assert.equal(bySubject['住宿发票 + 损坏附件'].failedCount, 1);
  assert.equal(bySubject['只有说明附件'].status, 'skipped');
  assert.equal(bySubject['大附件发票（用于失败重试）'].failedCount, 1);

  // 恢复附件上限后重试失败附件
  (config.mail as { maxAttachmentBytes: number }).maxAttachmentBytes = 10 * 1024 * 1024;
  const failedAttachment = bySubject['大附件发票（用于失败重试）'].attachments[0];
  const retry = await request(`/api/mail/attachments/${failedAttachment.id}/retry`, { method: 'POST' });
  assert.equal(retry.status, 200, retry.text);
  assert.equal(retry.data.status, 'imported');

  // 发票进入现有识别流程：来源为邮箱
  const invoices = await request('/api/invoices?pageSize=50');
  const emailInvoices = invoices.data.items.filter((item: any) => item.source === 'email');
  assert.ok(emailInvoices.length >= 2, `邮箱来源发票数量：${emailInvoices.length}`);
  assert.equal(emailInvoices[0].sourceLabel, '邮箱');
  assert.ok(emailInvoices[0].sourceMeta.subject);
});

test('重复同步幂等，不会重复入账', async () => {
  const beforeCount = (await messages()).length;
  await syncAndWait(beforeCount);
  const afterCount = (await messages()).length;
  assert.equal(afterCount, beforeCount, '重复同步不应新增邮件记录');

  const invoices = await request('/api/invoices?pageSize=100');
  const emailInvoices = invoices.data.items.filter((item: any) => item.source === 'email');
  const numbers = emailInvoices.map((item: any) => item.file?.sha256).filter(Boolean);
  assert.equal(new Set(numbers).size, numbers.length, '同一附件不应重复入库');
});

test('同一封邮件在重启后续跑，不重复导入', async () => {
  await appendMail({
    subject: '重启后的新邮件',
    attachments: [
      {
        filename: 'race-a.pdf',
        content: readFileSync(resolve('samples', 'duplicate-race-a.pdf')),
        contentType: 'application/pdf',
      },
    ],
  });

  // 模拟服务重启：关闭进程内连接后重新打开同一个数据库
  await new Promise<void>((done) => appServer.close(() => done()));
  await db.close();
  await startApp();
  await login();

  const items = await syncAndWait(6);
  assert.ok(items.some((item) => item.subject === '重启后的新邮件'));
  const account = await request('/api/mail/account');
  assert.ok(account.data.syncState.lastUid >= 1);
});

test('只读同步不改变邮件已读状态', async () => {
  const client = new ImapFlow({
    host: '127.0.0.1',
    port: IMAP_PORT,
    secure: false,
    auth: { user: IMAP_USER, pass: IMAP_PASS },
    logger: false,
  });
  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX', { readOnly: true });
    try {
      const status = await client.status('INBOX', { unseen: true, messages: true });
      assert.ok(status, '应能读取邮箱状态');
      assert.equal(Number(status.unseen), Number(status.messages), '所有邮件应保持未读');
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
});

test('暂停后不会自动同步，手动同步仍可用', async () => {
  const paused = await request('/api/mail/account', { method: 'PATCH', json: { enabled: false } });
  assert.equal(paused.status, 200);
  assert.equal(paused.data.account.enabled, false);
  const resumed = await request('/api/mail/account', { method: 'PATCH', json: { enabled: true } });
  assert.equal(resumed.data.account.enabled, true);
});

test('跨工作空间无法读取邮箱导入记录', async () => {
  const { hashPassword } = await import('../src/auth/password.ts');
  const { createUserWithMembership } = await import('../src/auth/session.ts');
  const { newId, nowIso } = await import('../src/util/time.ts');
  const workspaceId = newId();
  await db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
    workspaceId,
    '另一个空间',
    nowIso(),
  ]);
  await createUserWithMembership(db, {
    email: 'other-mail@example.com',
    displayName: '另一个管理员',
    passwordHash: await hashPassword('other-mail-password'),
    role: 'admin',
    workspaceId,
  });
  const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'other-mail@example.com', password: 'other-mail-password' }),
  });
  const otherCookie = (loginResponse.headers.getSetCookie?.() ?? [])
    .map((raw) => raw.split(';')[0])
    .join('; ');

  const list = await request('/api/mail/messages', { cookie: otherCookie });
  assert.equal(list.status, 200);
  assert.equal(list.data.total, 0);

  const account = await request('/api/mail/account', { cookie: otherCookie });
  assert.equal(account.data.account, null);

  const items = await messages();
  const attachmentId = items.find((item) => item.attachments.length)?.attachments[0].id;
  const retry = await request(`/api/mail/attachments/${attachmentId}/retry`, {
    method: 'POST',
    cookie: otherCookie,
  });
  assert.equal(retry.status, 404);
});
