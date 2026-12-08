#!/usr/bin/env node
/**
 * 备份/恢复自动验收：
 * 1) 备份当前数据目录（数据库 + 原件）
 * 2) 恢复到全新的临时目录并逐文件校验 SHA-256
 * 3) 用恢复后的目录启动应用，检查发票数量与原件可下载且哈希一致
 *
 * 用法：node scripts/verify-backup.mjs
 */
import { createHash } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { createBackup, restoreBackup } from './lib/backup-core.mjs';

const sourceData = resolve(process.env.DATA_DIR ?? './data');
const sourceDb = resolve(process.env.SQLITE_PATH ?? resolve(sourceData, 'invoice.db'));
const sourceFiles = resolve(process.env.INVOICE_STORAGE_DIR ?? resolve(sourceData, 'files'));
const work = resolve('tmp', `verify-backup-${Date.now()}`);
const port = Number(process.env.VERIFY_PORT ?? 18081);

let runtime = null;
try {
  console.log('【1】备份当前数据');
  if (!existsSync(sourceDb)) throw new Error(`没有可备份的数据库：${sourceDb}`);
  const backup = await createBackup({ sqlitePath: sourceDb, storageDir: sourceFiles, outDir: resolve(work, 'backup') });
  console.log(
    `  ✓ 备份完成：${backup.manifest.database.invoiceCount} 张发票记录，${backup.manifest.files.count} 个原件`,
  );

  console.log('【2】恢复到全新目录并校验 SHA-256');
  const restored = await restoreBackup({
    backupDir: backup.dir,
    dataDir: resolve(work, 'restored-data'),
    filesDir: resolve(work, 'restored-files'),
    force: true,
  });
  console.log(`  ✓ 恢复完成：${restored.invoiceCount} 条记录，${restored.restoredFiles} 个原件`);
  const expectedBatches = backup.manifest.database.batchCount ?? 0;
  if (restored.batchCount !== expectedBatches) {
    throw new Error(`报销批次数量不一致：恢复后 ${restored.batchCount}，备份记录 ${expectedBatches}`);
  }
  console.log(`  ✓ 报销批次数量一致：${restored.batchCount} 个`);

  console.log('【3】用恢复后的数据启动应用并核对');
  process.env.NODE_ENV = 'test';
  process.env.DATA_DIR = resolve(work, 'restored-data');
  process.env.SQLITE_PATH = resolve(work, 'restored-data', 'invoice.db');
  process.env.INVOICE_STORAGE_DIR = resolve(work, 'restored-files');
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
  if (list.total !== backup.manifest.database.invoiceCount) {
    throw new Error(`发票数量不一致：恢复后 ${list.total}，备份记录 ${backup.manifest.database.invoiceCount}`);
  }
  console.log(`  ✓ 恢复后发票数量一致：${list.total} 张`);

  const withFile = list.items.find((item) => item.file);
  if (!withFile) throw new Error('恢复数据中没有带原件的发票，无法验证原件');
  const response = await fetch(`${baseUrl}/api/invoices/${withFile.id}/download`, { headers: { cookie } });
  if (response.status !== 200) throw new Error(`原件下载失败：HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== withFile.file.sha256) throw new Error('还原后的原件 SHA-256 与数据库记录不一致');
  const inManifest = backup.manifest.files.items.some((item) => item.sha256 === hash);
  if (!inManifest) throw new Error('还原后的原件不在备份清单中');
  console.log(`  ✓ 原件可下载且校验一致：${withFile.file.originalName}（${hash.slice(0, 16)}…）`);

  console.log('\n备份恢复验收通过');
} catch (error) {
  console.error('\n备份恢复验收失败：', error.message);
  process.exitCode = 1;
} finally {
  if (runtime) {
    await new Promise((done) => runtime.server.close(done));
    await runtime.db.close();
  }
  rmSync(work, { recursive: true, force: true });
}
