#!/usr/bin/env node
/**
 * 本机真实 PostgreSQL（无需安装、无需 Docker）。
 * 使用 npm 包 @embedded-postgres/windows-x64 自带的 PostgreSQL 17 二进制。
 *
 * 注意：Windows 沙箱禁止跨进程操作，pg_ctl 的「受限令牌」与「发送停止信号」都会失败，
 * 因此这里直接以子进程方式启动 postgres，并用子进程句柄停止它（测试结束后自动清理）。
 *
 * 用法：
 *   node scripts/pg-local.mjs serve [--port 55432] [--db invoice_test] [--reset]
 *   node scripts/pg-local.mjs info
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const PG_BIN = resolve(here, '..', 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin');
export const defaultDataDir = resolve(here, '..', 'tmp', 'pgdata');
export const defaultPort = Number(process.env.PG_PORT ?? 55432);
export const defaultDatabase = process.env.PG_DATABASE ?? 'invoice_test';

function exe(name) {
  return join(PG_BIN, process.platform === 'win32' ? `${name}.exe` : name);
}

export function tcpOpen(port, host = '127.0.0.1', timeoutMs = 500) {
  return new Promise((done) => {
    const socket = net.connect({ port, host });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      done(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function waitForPort(port, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await tcpOpen(port)) return true;
    await new Promise((done) => setTimeout(done, 200));
  }
  return false;
}

function runInitdb(dataDir) {
  return new Promise((done, fail) => {
    const child = spawn(
      exe('initdb'),
      ['-D', dataDir, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--locale=C'],
      { stdio: 'ignore', windowsHide: true },
    );
    child.on('error', fail);
    child.on('exit', (code) => (code === 0 ? done() : fail(new Error(`initdb 失败（exit ${code}）`))));
  });
}

async function waitForReady(port, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    const client = new pg.Client({ connectionString: `postgres://postgres@127.0.0.1:${port}/postgres` });
    try {
      await client.connect();
      await client.query('SELECT 1');
      await client.end();
      return;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => undefined);
      await new Promise((done) => setTimeout(done, 250));
    }
  }
  throw new Error(`PostgreSQL 未就绪：${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

async function createDatabaseIfMissing(port, database) {
  const admin = new pg.Client({ connectionString: `postgres://postgres@127.0.0.1:${port}/postgres` });
  await admin.connect();
  try {
    const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
    if (existing.rowCount === 0) {
      await admin.query(`CREATE DATABASE "${database.replace(/"/g, '""')}"`);
    }
  } finally {
    await admin.end();
  }
}

/**
 * 启动（或复用一个已在运行的）本机 PostgreSQL，并确保目标数据库存在。
 * 返回的 stop() 只会在本进程启动了 postgres 时生效。
 */
export async function ensureLocalPostgres(options = {}) {
  const dataDir = resolve(options.dataDir ?? defaultDataDir);
  const port = Number(options.port ?? defaultPort);
  const database = options.database ?? defaultDatabase;

  mkdirSync(dataDir, { recursive: true });

  if (options.reset && existsSync(join(dataDir, 'PG_VERSION'))) {
    if (await tcpOpen(port)) {
      throw new Error(`端口 ${port} 上已有 PostgreSQL 在运行，无法重置数据目录`);
    }
    rmSync(dataDir, { recursive: true, force: true });
    mkdirSync(dataDir, { recursive: true });
  }

  if (typeof options.onLog === 'function') options.onLog(dataDir);

  if (!existsSync(join(dataDir, 'PG_VERSION'))) {
    await runInitdb(dataDir);
  }

  let child = null;
  if (!(await tcpOpen(port))) {
    // 清理上次异常退出留下的 pid 文件
    const pidFile = join(dataDir, 'postmaster.pid');
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8').split(/\r?\n/)[0]);
      if (!pid || !(await tcpOpen(port))) rmSync(pidFile, { force: true });
    }
    child = spawn(exe('postgres'), ['-D', dataDir, '-p', String(port), '-h', '127.0.0.1'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    if (!(await waitForPort(port))) {
      child.kill();
      throw new Error(`PostgreSQL 启动超时（端口 ${port}），数据目录 ${dataDir}`);
    }
  }

  await waitForReady(port);
  await createDatabaseIfMissing(port, database);

  return {
    port,
    database,
    dataDir,
    connectionString: `postgres://postgres@127.0.0.1:${port}/${database}`,
    adminConnectionString: `postgres://postgres@127.0.0.1:${port}/postgres`,
    startedHere: Boolean(child),
    async stop() {
      if (!child) return;
      const exited = new Promise((done) => child.once('exit', () => done(true)));
      child.kill();
      // 必须等到进程真正退出，否则紧接着用同一数据目录重启会卡在启动阶段
      await Promise.race([exited, new Promise((done) => setTimeout(() => done(false), 20000))]);
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline && (await tcpOpen(port))) {
        await new Promise((done) => setTimeout(done, 200));
      }
    },
  };
}

async function main() {
  const [command = 'serve', ...rest] = process.argv.slice(2);
  const arg = (name, fallback) => {
    const index = rest.indexOf(name);
    return index >= 0 && rest[index + 1] ? rest[index + 1] : fallback;
  };
  const dataDir = resolve(arg('--data', defaultDataDir));
  const port = Number(arg('--port', defaultPort));
  const database = arg('--db', defaultDatabase);

  if (command === 'info') {
    console.log(`postgres://postgres@127.0.0.1:${port}/${database}`);
    return;
  }
  if (command !== 'serve') {
    console.error(`未知命令：${command}（支持 serve / info）`);
    process.exitCode = 1;
    return;
  }

  const runtime = await ensureLocalPostgres({ dataDir, port, database, reset: rest.includes('--reset') });
  console.log(`PostgreSQL 就绪：${runtime.connectionString}`);
  console.log(`数据目录：${runtime.dataDir}`);
  console.log('按 Ctrl+C 停止（本进程托管 postgres 子进程）');

  const shutdown = async () => {
    await runtime.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  // 保持前台运行
  await new Promise(() => undefined);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}
