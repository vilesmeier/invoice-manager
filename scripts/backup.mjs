#!/usr/bin/env node
/**
 * 备份数据库与发票原件（应用运行中也可安全执行）。
 * 用法：node scripts/backup.mjs [输出目录]
 * 默认输出到 backups/backup-<时间戳>/
 */
import { resolve } from 'node:path';
import { createBackup } from './lib/backup-core.mjs';

const sqlitePath = resolve(process.env.SQLITE_PATH ?? './data/invoice.db');
const storageDir = resolve(process.env.INVOICE_STORAGE_DIR ?? './data/files');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outDir = resolve(process.argv[2] ?? `backups/backup-${stamp}`);

const { dir, manifest } = await createBackup({ sqlitePath, storageDir, outDir });
console.log('备份完成');
console.log(`  目录：${dir}`);
console.log(`  数据库：${manifest.database.file}（${(manifest.database.bytes / 1024).toFixed(1)} KB，${manifest.database.invoiceCount} 张发票记录）`);
console.log(`  原件：${manifest.files.count} 个文件（${(manifest.files.bytes / 1024 / 1024).toFixed(2)} MB）`);
console.log('  校验：manifest.json 已记录 SHA-256，可用 npm run restore 校验并恢复');
