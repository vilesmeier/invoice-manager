#!/usr/bin/env node
/**
 * PostgreSQL 备份 / 恢复自动验收：
 * 1) 备份当前 PostgreSQL（业务表 + 原件）
 * 2) 恢复到全新的数据库与原件目录（逐表、逐文件校验）
 * 3) 用恢复后的数据库启动应用，核对记录数与原件 SHA-256
 *
 * 用法：node scripts/verify-pg-backup.mjs
 * 环境：DATABASE_URL（源库）、INVOICE_STORAGE_DIR（源原件目录）
 */
import { createHash } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { dumpPostgres, restorePostgres } from './lib/pg-backup-core.mjs';

const sourceUrl = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:55432/invoice_migrated';
const storageDir = resolve(process.env.INVOICE_STORAGE_DIR ?? './data/files');
const work = resolve('tmp', `verify-pg-${Date.now()}`);
const targetDatabase = process.env.PG_VERIFY_TARGET_DATABASE ?? 'invoice_restored';
const port = Number(process.env.VERIFY_PORT ?? 18082);

function urlWithDatabase(url, database) {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

async function ensureDatabase(url) {
  const parsed = new URL(url);
  const database = parsed.pathname.replace(/^\//, '');
  const adminUrl = new URL(url);
  adminUrl.pathname = '/postgres';
  const client = new pg.Client({ connectionString: adminUrl.toString() });
  await client.connect();
  try {
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
    if (existing.rowCount === 0) await client.query(`CREATE DATABASE "${database}"`);
  } finally {
    await client.end();
  }
}

let runtime = null;
try {
  console.log('【1】备份 PostgreSQL');
  if (!existsSync(storageDir)) throw new Error(`原件目录不存在：${storageDir}`);
  const backup = await dumpPostgres({
    databaseUrl: sourceUrl,
    storageDir,
    outDir: resolve(work, 'backup'),
  });
  const rows = Object.values(backup.manifest.database.tables).reduce((sum, value) => sum + value, 0);
  console.log(`  ✓ 备份完成：${rows} 行数据，${backup.manifest.files.count} 个原件`);

  console.log('【2】恢复到全新数据库与目录');
  const targetUrl = urlWithDatabase(sourceUrl, targetDatabase);
  await ensureDatabase(targetUrl);
  const restoredFiles = resolve(work, 'restored-files');
  const restored = await restorePostgres({
    backupDir: backup.dir,
    databaseUrl: targetUrl,
    storageDir: restoredFiles,
    force: true,
  });
  console.log(
    `  ✓ 恢复完成：${restored.restoredFiles} 个原件，逐表记录数一致（invoices=${restored.counts.invoices}，batches=${restored.counts.reimbursement_batches}）`,
  );

  console.log('【3】用恢复后的数据启动应用并核对');
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_DRIVER = 'postgres';
  process.env.DATABASE_URL = targetUrl;
  process.env.DATA_DIR = resolve(work, 'restored-data');
  process.env.INVOICE_STORAGE_DIR = restoredFiles;
  process.env.APP_HOST = '127.0.0.1';
  process.env.APP_PORT = String(port);
  process.env.LOG_LEVEL = 'warn';

  const { start } = await import('../src/server.ts');
  runtime = await start();
  const baseUrl = `http://127.0.0.1:${port}`;
  const email = process.env.ADMIN_EMAIL ?? 'admin@example.com';
  const password = process.env.ADMIN_PASSWORD ?? 'invoice-admin-2025';
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (login.status !== 200) throw new Error(`恢复后登录失败：HTTP ${login.status}`);
  const cookie = (login.headers.getSetCookie?.() ?? []).map((raw) => raw.split(';')[0]).join('; ');

  const list = await fetch(`${baseUrl}/api/invoices?pageSize=200`, { headers: { cookie } }).then((r) => r.json());
  const expected = backup.manifest.database.tables.invoices;
  if (list.total !== expected) throw new Error(`发票数量不一致：恢复后 ${list.total}，备份 ${expected}`);
  console.log(`  ✓ 恢复后发票数量一致：${list.total} 张`);

  const batches = await fetch(`${baseUrl}/api/reimbursement-batches`, { headers: { cookie } }).then((r) => r.json());
  const expectedBatches = backup.manifest.database.tables.reimbursement_batches;
  if (batches.total !== expectedBatches) {
    throw new Error(`报销批次数量不一致：恢复后 ${batches.total}，备份 ${expectedBatches}`);
  }
  console.log(`  ✓ 报销批次数量一致：${batches.total} 个`);

  const withFile = list.items.find((item) => item.file);
  if (!withFile) throw new Error('恢复数据中没有带原件的发票');
  const response = await fetch(`${baseUrl}/api/invoices/${withFile.id}/download`, { headers: { cookie } });
  if (response.status !== 200) throw new Error(`原件下载失败：HTTP ${response.status}`);
  const hash = createHash('sha256').update(new Uint8Array(await response.arrayBuffer())).digest('hex');
  if (hash !== withFile.file.sha256) throw new Error('恢复后原件 SHA-256 与数据库记录不一致');
  if (!backup.manifest.files.items.some((item) => item.sha256 === hash)) {
    throw new Error('恢复后原件不在备份清单中');
  }
  console.log(`  ✓ 原件可下载且校验一致：${withFile.file.originalName}（${hash.slice(0, 16)}…）`);

  const projects = await fetch(`${baseUrl}/api/projects`, { headers: { cookie } }).then((r) => r.json());
  if (projects.items.length !== backup.manifest.database.tables.projects) {
    throw new Error('恢复后项目数量不一致');
  }
  console.log(`  ✓ 项目数量一致：${projects.items.length} 个`);

  console.log('\nPostgreSQL 备份恢复验收通过');
} catch (error) {
  console.error('\nPostgreSQL 备份恢复验收失败：', error.message);
  process.exitCode = 1;
} finally {
  if (runtime) {
    await new Promise((done) => runtime.server.close(done));
    await runtime.db.close();
  }
  rmSync(work, { recursive: true, force: true });
}
