#!/usr/bin/env node
/**
 * 从备份恢复数据库与原件（默认拒绝覆盖已有数据库）。
 * 用法：node scripts/restore.mjs <备份目录> [--data ./data] [--files ./data/files] [--force]
 */
import { resolve } from 'node:path';
import { restoreBackup } from './lib/backup-core.mjs';

const args = process.argv.slice(2);
const backupDir = args.find((arg) => !arg.startsWith('--'));
if (!backupDir) {
  console.error('用法：node scripts/restore.mjs <备份目录> [--data ./data] [--files ./data/files] [--force]');
  process.exit(1);
}

function option(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const dataDir = resolve(option('--data', process.env.DATA_DIR ?? './data'));
const filesDir = resolve(option('--files', process.env.INVOICE_STORAGE_DIR ?? './data/files'));
const force = args.includes('--force');

const result = await restoreBackup({
  backupDir: resolve(backupDir),
  dataDir,
  filesDir,
  force,
});

console.log('恢复完成');
console.log(`  数据库：${result.database}（${result.invoiceCount} 张发票记录）`);
console.log(`  原件：${result.files}（${result.restoredFiles} 个文件，已逐一校验 SHA-256）`);
console.log(`  备份时间：${result.createdBy}`);
