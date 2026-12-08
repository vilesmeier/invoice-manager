#!/usr/bin/env node
/**
 * 把第一阶段 SQLite 数据迁移到空 PostgreSQL。
 *
 * - 保留发票、项目、成员关系、操作记录、识别记录与原件引用（ID、时间戳原样保留）
 * - 迁移前对目标库执行 PostgreSQL 迁移；目标库非空时拒绝执行（--force 可清空重来）
 * - 迁移后核对每张表记录数，并逐文件校验原文 SHA-256
 * - 源 SQLite 以只读方式打开，不会被修改
 *
 * 用法：
 *   node scripts/migrate-sqlite-to-pg.mjs \
 *     --sqlite ./data/invoice.db \
 *     --postgres postgres://invoice:password@127.0.0.1:5432/invoice \
 *     --storage ./data/files
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { migrate } from '../src/db/migrate.ts';
import { PostgresDatabase } from '../src/db/postgres.ts';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const sqlitePath = resolve(option('--sqlite', process.env.SQLITE_PATH ?? './data/invoice.db'));
const postgresUrl = option('--postgres', process.env.DATABASE_URL ?? '');
const storageDir = resolve(
  option('--storage', process.env.INVOICE_STORAGE_DIR ?? './data/files'),
);
const force = args.includes('--force');

if (!postgresUrl) {
  console.error('缺少 --postgres（或 DATABASE_URL）');
  process.exit(1);
}
if (!existsSync(sqlitePath)) {
  console.error(`SQLite 文件不存在：${sqlitePath}`);
  process.exit(1);
}

// 迁移顺序满足外键依赖
const TABLES = [
  'workspaces',
  'users',
  'workspace_members',
  'projects',
  'invoice_files',
  'invoices',
  'invoice_items',
  'invoice_events',
  'recognition_runs',
  'app_settings',
  'reimbursement_batches',
  'reimbursement_batch_invoices',
  'reimbursement_batch_events',
];

function sha256File(path) {
  return new Promise((done, fail) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', fail);
    stream.on('end', () => done(hash.digest('hex')));
  });
}

const source = new DatabaseSync(sqlitePath, { readOnly: true });

async function ensureTargetDatabase(url) {
  const parsed = new URL(url);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!database) throw new Error('DATABASE_URL 缺少数据库名');
  const adminUrl = new URL(url);
  adminUrl.pathname = '/postgres';
  const client = new pg.Client({ connectionString: adminUrl.toString() });
  await client.connect();
  try {
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
    if (existing.rowCount === 0) {
      await client.query(`CREATE DATABASE "${database.replace(/"/g, '""')}"`);
      console.log(`已创建目标数据库：${database}`);
    }
  } finally {
    await client.end();
  }
}

await ensureTargetDatabase(postgresUrl);
const db = await PostgresDatabase.create({ connectionString: postgresUrl, ssl: false, maxConnections: 4 });

try {
  console.log(`源 SQLite：${sqlitePath}`);
  console.log(`目标 PostgreSQL：${postgresUrl.replace(/:\/\/[^@]*@/, '://***@')}`);

  await migrate(db, resolve('migrations/postgres'));
  console.log('目标库迁移：完成');

  const existing = await db.get('SELECT COUNT(*) AS total FROM invoices');
  if (Number(existing.total) > 0) {
    if (!force) {
      throw new Error('目标库已有发票数据。确认要清空重建请加 --force');
    }
    await db.exec(
      'TRUNCATE reimbursement_batch_events, reimbursement_batch_invoices, reimbursement_batches, invoice_events, recognition_runs, invoice_items, invoices, invoice_files, projects, workspace_members, users, workspaces, app_settings CASCADE',
    );
    console.log('目标库已清空（--force）');
  }

  let totalRows = 0;
  const copied = {};
  const sourceTables = new Set(
    source.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name),
  );
  await db.transaction(async (tx) => {
    for (const table of TABLES) {
      if (!sourceTables.has(table)) {
        copied[table] = 0;
        console.log(`  跳过 ${table}: 源库无此表（旧版本）`);
        continue;
      }
      const rows = source.prepare(`SELECT * FROM ${table}`).all();
      copied[table] = rows.length;
      totalRows += rows.length;
      if (!rows.length) continue;
      const columns = Object.keys(rows[0]);
      const placeholders = columns.map(() => '?').join(', ');
      const statement = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`;
      for (const row of rows) {
        await tx.run(
          statement,
          columns.map((column) => {
            const value = row[column];
            if (value === undefined) return null;
            if (typeof value === 'bigint') return Number(value);
            return value;
          }),
        );
      }
      console.log(`  复制 ${table}: ${rows.length} 行`);
    }
  });

  // 记录数核对
  let mismatched = 0;
  for (const table of TABLES) {
    const target = await db.get(`SELECT COUNT(*) AS total FROM ${table}`);
    const targetCount = Number(target.total);
    const sourceCount = copied[table] ?? 0;
    if (targetCount !== sourceCount) {
      mismatched += 1;
      console.error(`  ✗ ${table} 记录数不一致：源 ${sourceCount}，目标 ${targetCount}`);
    }
  }
  if (mismatched > 0) throw new Error('记录数核对失败');
  console.log(`记录数核对：${TABLES.length} 张表一致，共 ${totalRows} 行`);

  // 原件 SHA-256 核对
  const files = source.prepare('SELECT storage_path, original_name, sha256 FROM invoice_files').all();
  let checked = 0;
  let missing = 0;
  let mismatch = 0;
  for (const file of files) {
    const absolute = resolve(storageDir, file.storage_path);
    if (!existsSync(absolute)) {
      missing += 1;
      console.error(`  ✗ 原件缺失：${file.original_name}（${file.storage_path}）`);
      continue;
    }
    const digest = await sha256File(absolute);
    if (digest !== file.sha256) {
      mismatch += 1;
      console.error(`  ✗ 原件哈希不一致：${file.original_name}`);
      continue;
    }
    checked += 1;
  }
  if (missing || mismatch) throw new Error('原件核对失败');
  console.log(`原件核对：${checked} 个文件 SHA-256 与数据库记录一致（${storageDir}）`);

  // 目标库抽查
  const stats = await db.get(
    `SELECT (SELECT COUNT(*) FROM invoices) AS invoices,
            (SELECT COUNT(*) FROM projects) AS projects,
            (SELECT COUNT(*) FROM invoice_events) AS events,
            (SELECT COUNT(*) FROM workspace_members) AS members`,
  );
  console.log(
    `目标库统计：发票 ${stats.invoices}，项目 ${stats.projects}，操作记录 ${stats.events}，成员 ${stats.members}`,
  );
  console.log('\n迁移完成。源 SQLite 未做任何修改，建议先做一次备份再切换 DATABASE_DRIVER=postgres。');
} catch (error) {
  console.error(`\n迁移失败：${error.message}`);
  process.exitCode = 1;
} finally {
  await db.close();
  source.close();
}
