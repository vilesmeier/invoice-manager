#!/usr/bin/env node
/**
 * PostgreSQL 逻辑备份（业务表 JSON + 原件目录 + SHA-256 清单）。
 * 用法：node scripts/backup-pg.mjs [输出目录]
 * 环境：DATABASE_URL、INVOICE_STORAGE_DIR
 */
import { resolve } from 'node:path';
import { dumpPostgres } from './lib/pg-backup-core.mjs';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('缺少 DATABASE_URL');
  process.exit(1);
}
const storageDir = resolve(process.env.INVOICE_STORAGE_DIR ?? './data/files');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outDir = resolve(process.argv[2] ?? `backups/pg-${stamp}`);

const { dir, manifest } = await dumpPostgres({ databaseUrl, storageDir, outDir });
const rows = Object.values(manifest.database.tables).reduce((sum, value) => sum + value, 0);
console.log('PostgreSQL 备份完成');
console.log(`  目录：${dir}`);
console.log(`  数据表：${Object.keys(manifest.database.tables).length} 张，共 ${rows} 行`);
console.log(`  原件：${manifest.files.count} 个文件（${(manifest.files.bytes / 1024 / 1024).toFixed(2)} MB）`);
console.log('  校验：manifest.json 记录每个表与每个原件的 SHA-256');
