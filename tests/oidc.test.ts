import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import Provider from 'oidc-provider';
import { loadConfig, type AppConfig } from '../src/config.ts';
import type { Database } from '../src/db/index.ts';
import { openAndMigrate } from '../src/db/open.ts';
import { bootstrap } from '../src/bootstrap.ts';
import { createApp } from '../src/http/app.ts';
import { RecognitionQueue, ensureStorageDir } from '../src/pdf/recognize.ts';

const OP_PORT = 18090;
const APP_PORT = 18091;
const ISSUER = `http://127.0.0.1:${OP_PORT}`;
const APP = `http://127.0.0.1:${APP_PORT}`;
const REDIRECT_URI = `${APP}/api/auth/oidc/callback`;

const accounts: Record<string, { email: string; name: string }> = {
  alice: { email: 'alice@example.com', name: 'Alice' },
  bob: { email: 'alice@example.com', name: 'Bob' },
  carol: { email: 'carol@example.com', name: 'Carol' },
};

let currentAccount = 'alice';
let config: AppConfig;
let provider: any;
let opServer: http.Server;
let appServer: http.Server;
let db: Database;
let workDir = '';

/** 按 origin 分开保存 Cookie，模拟浏览器跳转。 */
class Jar {
  #cookies = new Map<string, string>();

  header(url: string): string {
    const origin = new URL(url).origin;
    const parts: string[] = [];
    for (const [key, value] of this.#cookies) {
      const [cookieOrigin, name] = key.split('|');
      if (cookieOrigin === origin) parts.push(`${name}=${value}`);
    }
    return parts.join('; ');
  }

  store(url: string, response: Response): void {
    const origin = new URL(url).origin;
    for (const raw of response.headers.getSetCookie?.() ?? []) {
      const [pair] = raw.split(';');
      const index = pair.indexOf('=');
      if (index < 0) continue;
      this.#cookies.set(`${origin}|${pair.slice(0, index).trim()}`, pair.slice(index + 1).trim());
    }
  }

  clear(): void {
    this.#cookies.clear();
  }
}

const jar = new Jar();

async function get(url: string): Promise<Response> {
  const response = await fetch(url, { redirect: 'manual', headers: { cookie: jar.header(url) } });
  jar.store(url, response);
  return response;
}

async function loginWithAccount(accountId: string): Promise<{ callbackUrl: string; location: string }> {
  currentAccount = accountId;
  // 清空 OP 会话，强制每次走完整登录流程（模拟不同浏览器/账号）
  jar.clear();
  const start = await get(`${APP}/api/auth/oidc/start`);
  assert.equal(start.status, 302, 'start 应重定向到 OP');
  let url = new URL(start.headers.get('location')!, APP);
  for (let hop = 0; hop < 15; hop += 1) {
    const response = await get(url.href);
    assert.ok(response.status >= 300 && response.status < 400, `${url.href} 应返回重定向，实际 ${response.status}`);
    const next = new URL(response.headers.get('location')!, url);
    if (next.pathname === '/api/auth/oidc/callback') {
      const callback = await get(next.href);
      assert.ok(callback.status >= 300 && callback.status < 400, 'callback 应重定向');
      return { callbackUrl: next.href, location: callback.headers.get('location') ?? '' };
    }
    url = next;
  }
  throw new Error('OIDC 跳转次数过多');
}

before(async () => {
  provider = new Provider(ISSUER, {
    clients: [
      {
        client_id: 'invoice-test',
        client_secret: 'test-secret',
        redirect_uris: [REDIRECT_URI],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_basic',
      },
    ],
    claims: {
      openid: ['sub'],
      profile: ['name'],
      email: ['email', 'email_verified'],
    },
    conformIdTokenClaims: false,
    features: { devInteractions: { enabled: false } },
    cookies: { keys: ['oidc-test-key-1', 'oidc-test-key-2'] },
    findAccount: async (_ctx: unknown, id: string) => ({
      accountId: id,
      async claims() {
        return {
          sub: id,
          email: accounts[id]?.email ?? `${id}@example.com`,
          email_verified: true,
          name: accounts[id]?.name ?? id,
        };
      },
    }),
    interactions: {
      url: async (_ctx: unknown, interaction: { uid: string }) => `${ISSUER}/interaction/${interaction.uid}`,
    },
  });
  const providerHandler = provider.callback();
  opServer = http.createServer((req, res) => {
    if (req.url?.startsWith('/interaction/')) {
      void (async () => {
        try {
          const details = await provider.interactionDetails(req, res);
          if (details.prompt.name === 'login') {
            await provider.interactionFinished(
              req,
              res,
              { login: { accountId: currentAccount } },
              { mergeWithLastSubmission: false },
            );
            return;
          }
          if (details.prompt.name === 'consent') {
            const grant = new provider.Grant({
              accountId: details.session.accountId,
              clientId: details.params.client_id,
            });
            grant.addOIDCScope('openid email profile');
            const grantId = await grant.save();
            await provider.interactionFinished(
              req,
              res,
              { consent: { grantId } },
              { mergeWithLastSubmission: true },
            );
            return;
          }
          res.statusCode = 500;
          res.end(`unexpected prompt: ${details.prompt.name}`);
        } catch (error) {
          console.error('interaction error:', error);
          res.statusCode = 500;
          res.end('interaction error');
        }
      })();
      return;
    }
    providerHandler(req, res);
  });
  provider.on('server_error', (_ctx: unknown, error: unknown) => {
    console.error('OP server_error:', error instanceof Error ? error.stack : error);
  });
  opServer.listen(OP_PORT, '127.0.0.1');
  await once(opServer, 'listening');

  mkdirSync(resolve('tmp'), { recursive: true });
  workDir = mkdtempSync(join(resolve('tmp'), 'oidc-test-'));
  mkdirSync(join(workDir, 'files'), { recursive: true });
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = join(workDir, 'oidc.db');
  process.env.DATA_DIR = workDir;
  process.env.INVOICE_STORAGE_DIR = join(workDir, 'files');
  process.env.AUTH_MODE = 'oidc';
  process.env.LOCAL_LOGIN_ENABLED = 'false';
  process.env.APP_BASE_URL = APP;
  process.env.APP_PORT = String(APP_PORT);
  process.env.APP_HOST = '127.0.0.1';
  process.env.OIDC_ISSUER = ISSUER;
  process.env.OIDC_CLIENT_ID = 'invoice-test';
  process.env.OIDC_CLIENT_SECRET = 'test-secret';
  process.env.OIDC_REDIRECT_URI = REDIRECT_URI;
  process.env.OIDC_BOOTSTRAP_ADMIN = 'true';
  process.env.WORKSPACE_NAME = 'OIDC 测试空间';
  process.env.ADMIN_EMAIL = 'local-admin@example.com';
  process.env.ADMIN_PASSWORD = 'local-admin-password';
  process.env.LOG_LEVEL = 'error';

  config = loadConfig();
  ensureStorageDir(config);
  const opened = await openAndMigrate(config);
  db = opened.db;
  await bootstrap(db, config);
  const queue = new RecognitionQueue(db, config);
  const app = createApp({ config, db, queue });
  appServer = app.listen(APP_PORT, '127.0.0.1');
  await once(appServer, 'listening');
});

after(async () => {
  if (appServer) await new Promise<void>((done) => appServer.close(() => done()));
  if (db) await db.close();
  if (opServer) await new Promise<void>((done) => opServer.close(() => done()));
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

test('OIDC 模式下本地密码登录被关闭', async () => {
  const configResponse = await get(`${APP}/api/auth/config`);
  const config = await configResponse.json();
  assert.equal(config.mode, 'oidc');
  assert.equal(config.oidcEnabled, true);
  assert.equal(config.localLoginEnabled, false);

  const login = await fetch(`${APP}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'local-admin@example.com', password: 'local-admin-password' }),
  });
  assert.equal(login.status, 400);
});

test('首个 OIDC 用户成为管理员并获得默认工作空间', async () => {
  const result = await loginWithAccount('alice');
  assert.equal(result.location, '/');
  assert.ok(jar.header(APP).includes('invoice_sid'), '应下发会话 Cookie');

  const me = await get(`${APP}/api/auth/me`);
  assert.equal(me.status, 200);
  const data = await me.json();
  assert.equal(data.user.email, 'alice@example.com');
  assert.equal(data.user.role, 'admin');
  assert.equal(data.workspace.name, 'OIDC 测试空间');
});

test('退出后会话失效', async () => {
  const logout = await fetch(`${APP}/api/auth/logout`, {
    method: 'POST',
    headers: { cookie: jar.header(APP) },
  });
  assert.equal(logout.status, 200);
  jar.store(APP, logout);
  const me = await get(`${APP}/api/auth/me`);
  assert.equal(me.status, 401);
});

test('无效 state 不会建立会话', async () => {
  const response = await get(`${APP}/api/auth/oidc/callback?state=bogus&code=x`);
  assert.equal(response.status, 302);
  assert.match(response.headers.get('location') ?? '', /login_error=invalid_state/);
  const me = await get(`${APP}/api/auth/me`);
  assert.equal(me.status, 401);
});

test('重放回调只会成功一次', async () => {
  const first = await loginWithAccount('alice');
  assert.equal(first.location, '/');
  const me = await get(`${APP}/api/auth/me`);
  assert.equal(me.status, 200);

  // 同一个 state 再次回调
  const replay = await get(first.callbackUrl);
  assert.equal(replay.status, 302);
  assert.match(replay.headers.get('location') ?? '', /login_error=invalid_state/);
});

test('同邮箱不同身份不会被自动合并', async () => {
  const before = await get(`${APP}/api/auth/me`);
  if (before.status === 200) {
    await fetch(`${APP}/api/auth/logout`, { method: 'POST', headers: { cookie: jar.header(APP) } });
  }
  // bob 的邮箱与已绑定账号 alice 相同，但 sub 不同
  const result = await loginWithAccount('bob');
  assert.match(result.location, /login_error=identity_conflict/);
  const me = await get(`${APP}/api/auth/me`);
  assert.equal(me.status, 401);
});

test('新用户登录不授予工作空间权限，管理员添加后才可访问', async () => {
  const pending = await loginWithAccount('carol');
  assert.match(pending.location, /login_pending=1/);
  let me = await get(`${APP}/api/auth/me`);
  assert.equal(me.status, 401, '未授权用户不应获得会话');

  // 管理员 alice 登录
  await loginWithAccount('alice');
  me = await get(`${APP}/api/auth/me`);
  assert.equal(me.status, 200);
  const adminCookie = jar.header(APP);

  const members = await fetch(`${APP}/api/members`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ email: 'carol@example.com', displayName: 'Carol', role: 'member' }),
  });
  assert.equal(members.status, 201, await members.text());

  const carolLogin = await loginWithAccount('carol');
  assert.equal(carolLogin.location, '/');
  const carolMe = await get(`${APP}/api/auth/me`);
  assert.equal(carolMe.status, 200);
  const carolData = await carolMe.json();
  assert.equal(carolData.user.role, 'member');
});

test('普通成员与管理员权限不同', async () => {
  // 以 carol（成员）身份
  await loginWithAccount('carol');
  const memberCookie = jar.header(APP);

  const createMember = await fetch(`${APP}/api/members`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: memberCookie },
    body: JSON.stringify({ email: 'x@example.com', displayName: 'X', password: 'password-123' }),
  });
  assert.equal(createMember.status, 403);

  const list = await fetch(`${APP}/api/invoices`, { headers: { cookie: memberCookie } });
  assert.equal(list.status, 200);

  const removeInvoice = await fetch(`${APP}/api/invoices/not-exists`, {
    method: 'DELETE',
    headers: { cookie: memberCookie },
  });
  assert.equal(removeInvoice.status, 403);

  // 管理员可以管理成员
  await loginWithAccount('alice');
  const adminList = await fetch(`${APP}/api/members`, { headers: { cookie: jar.header(APP) } });
  assert.equal(adminList.status, 200);
  const data = await adminList.json();
  assert.ok(data.items.some((item: any) => item.email === 'carol@example.com'));
});

test('关闭 OIDC 自动注册后，未知邮箱被拒绝且不创建用户', async () => {
  const oidcSettings = config.auth.oidc as { autoRegister: boolean };
  const original = oidcSettings.autoRegister;
  oidcSettings.autoRegister = false;
  try {
    const result = await loginWithAccount('dave');
    assert.match(result.location, /login_error=registration_disabled/);
    const created = await db.get<{ total: number }>(
      'SELECT COUNT(*) AS total FROM users WHERE lower(email) = ?',
      ['dave@example.com'],
    );
    assert.equal(Number(created?.total ?? 0), 0);
  } finally {
    oidcSettings.autoRegister = original;
  }
});
