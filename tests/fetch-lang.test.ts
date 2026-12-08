import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';

/**
 * ocr-service/scripts/fetch-lang.mjs 的行为测试。
 *
 * 用本地 HTTP 服务代替 tessdata.projectnaptha.com：
 * - 校验通过的已有文件必须直接复用；
 * - 截断文件必须重新下载并通过 gzip 校验后替换；
 * - 下载失败 / 中途断开时，目标路径不能留下半成品。
 */
const script = resolve('ocr-service', 'scripts', 'fetch-lang.mjs');
const language = 'chi_sim';
const targetName = `${language}.traineddata.gz`;
const payload = Buffer.from('中文语言包占位内容，用于验证 gzip 完整性。\n'.repeat(2048));
const validGzip = gzipSync(payload);

const workDirs: string[] = [];

function makeWorkDir(): string {
  mkdirSync(resolve('tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('tmp'), 'fetch-lang-test-'));
  workDirs.push(dir);
  return dir;
}

function entries(dir: string): string[] {
  return readdirSync(dir).sort();
}

interface FetchResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runFetch(dir: string, baseUrl: string): Promise<FetchResult> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TESSDATA_BASE: baseUrl,
    TESSDATA_DIR: dir,
  };
  // 测试请求只访问本机，显式去掉继承来的代理，避免受执行环境影响。
  for (const key of [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
    'NODE_USE_ENV_PROXY',
  ]) {
    delete env[key];
  }
  env.NO_PROXY = '127.0.0.1,localhost,::1';
  env.no_proxy = env.NO_PROXY;

  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [script, language], {
      cwd: resolve('.'),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      fail(new Error(`fetch-lang 超时\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 20_000);
    child.once('error', (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      done({ code, stdout, stderr });
    });
  });
}

async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => done());
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

after(() => {
  for (const dir of workDirs) rmSync(dir, { recursive: true, force: true });
});

describe('fetch-lang 语言包下载', () => {
  test('校验通过的已有语言包直接复用，不发起下载', async () => {
    const dir = makeWorkDir();
    const target = join(dir, targetName);
    writeFileSync(target, validGzip);
    let requests = 0;
    const server = await listen((_req, res) => {
      requests += 1;
      res.writeHead(500).end('不应被请求');
    });

    try {
      const result = await runFetch(dir, server.url);
      assert.equal(result.code, 0, result.stderr);
      assert.equal(requests, 0, '已有完整文件时不应访问网络');
      assert.deepEqual(readFileSync(target), validGzip, '完整文件不应被改写');
      assert.deepEqual(entries(dir), [targetName]);
      assert.match(result.stdout, /已存在/);
    } finally {
      await server.close();
    }
  });

  test('截断的语言包会重新下载，校验通过后替换', async () => {
    const dir = makeWorkDir();
    const target = join(dir, targetName);
    writeFileSync(target, validGzip.subarray(0, Math.floor(validGzip.length / 2)));
    let requests = 0;
    const server = await listen((_req, res) => {
      requests += 1;
      res.writeHead(200, { 'content-type': 'application/gzip' }).end(validGzip);
    });

    try {
      const result = await runFetch(dir, server.url);
      assert.equal(result.code, 0, result.stderr);
      assert.equal(requests, 1, '截断文件应触发一次重新下载');
      const restored = readFileSync(target);
      assert.deepEqual(restored, validGzip);
      assert.deepEqual(gunzipSync(restored), payload);
      assert.deepEqual(entries(dir), [targetName], '不应残留临时文件');
    } finally {
      await server.close();
    }
  });

  test('下载失败时不留下目标文件或临时文件（含已有截断包）', async () => {
    const dir = makeWorkDir();
    const target = join(dir, targetName);
    writeFileSync(target, validGzip.subarray(0, 64));
    let requests = 0;
    const server = await listen((_req, res) => {
      requests += 1;
      res.writeHead(500, { 'content-type': 'text/plain' }).end('download failed');
    });

    try {
      const result = await runFetch(dir, server.url);
      assert.notEqual(result.code, 0, '下载失败应返回非零退出码');
      assert.equal(requests, 1);
      assert.equal(existsSync(target), false, '下载失败不应留下残缺的目标文件');
      assert.deepEqual(entries(dir), [], '下载失败不应残留临时文件');
      assert.match(result.stderr, /下载失败|HTTP 500/);
    } finally {
      await server.close();
    }
  });

  test('响应中途断开时不留下被误判为完整的目标文件', async () => {
    const dir = makeWorkDir();
    let requests = 0;
    const server = await listen((_req, res) => {
      requests += 1;
      res.writeHead(200, {
        'content-type': 'application/gzip',
        'content-length': String(validGzip.length),
      });
      res.write(validGzip.subarray(0, 32));
      setTimeout(() => res.destroy(), 10);
    });

    try {
      const result = await runFetch(dir, server.url);
      assert.notEqual(result.code, 0, '截断的响应应导致失败');
      assert.equal(requests, 1);
      assert.equal(existsSync(join(dir, targetName)), false, '半成品不能出现在目标路径');
      assert.deepEqual(entries(dir), [], '中断的临时文件应被清理');
    } finally {
      await server.close();
    }
  });
});
