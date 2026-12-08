#!/usr/bin/env node
/**
 * 从 PostgreSQL 逻辑备份恢复数据库与原件。
 * 用法：node scripts/restore-pg.mjs <备份目录> [--postgres <url>] [--storage ./data/files] [--force]
 */
import { resolve } from 'node:path';
import { restorePostgres } from './lib/pg-backup-core.mjs';

const args = process.argv.slice(2);
const backupDir = args.find((arg) => !arg.startsWith('--'));
if (!backupDir) {
  console.error('用法：node scripts/restore-pg.mjs <备份目录> [--postgres <url>] [--storage ./data/files] [--force]');
  process.exit(1);
}
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const databaseUrl = option('--postgres', process.env.DATABASE_URL ?? '');
if (!databaseUrl) {
  console.error('缺少 --postgres 或 DATABASE_URL');
  process.exit(1);
}
const storageDir = resolve(option('--storage', process.env.INVOICE_STORAGE_DIR ?? './data/files'));
const force = args.includes('--force');

const result = await restorePostgres({ backupDir: resolve(backupDir), databaseUrl, storageDir, force });
console.log('PostgreSQL 恢复完成');
console.log(`  备份时间：${result.createdAt}`);
console.log(`  原件：${result.restoredFiles} 个文件（已校验 SHA-256）`);
console.log(`  记录：${Object.entries(result.counts).map(([table, count]) => `${table}=${count}`).join('，')}`);
