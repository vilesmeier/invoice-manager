import { createHash } from 'node:crypto';
import {
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import pg from 'pg';
import { migrate } from '../../src/db/migrate.ts';
import { PostgresDatabase } from '../../src/db/postgres.ts';

export const PG_TABLES = [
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

export function sha256File(path) {
  return new Promise((done, fail) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', fail);
    stream.on('end', () => done(hash.digest('hex')));
  });
}

function walk(dir) {
  const result = [];
  if (!existsSync(dir)) return result;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) result.push(...walk(full));
    else if (entry.isFile()) result.push(full);
  }
  return result;
}

/**
 * PostgreSQL 逻辑备份：在只读可重复读事务中导出全部业务表为 JSON，
 * 同时复制原件目录，并写入逐文件 SHA-256 清单。
 */
export async function dumpPostgres({ databaseUrl, storageDir, outDir }) {
  const target = resolve(outDir);
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  mkdirSync(join(target, 'data'), { recursive: true });

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const counts = {};
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    for (const table of PG_TABLES) {
      const result = await client.query(`SELECT * FROM ${table}`);
      counts[table] = result.rowCount;
      writeFileSync(join(target, 'data', `${table}.json`), `${JSON.stringify(result.rows)}\n`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }

  const dumpSha256 = {};
  for (const table of PG_TABLES) {
    dumpSha256[table] = await sha256File(join(target, 'data', `${table}.json`));
  }

  const sourceFiles = resolve(storageDir);
  const targetFiles = join(target, 'files');
  if (existsSync(sourceFiles)) cpSync(sourceFiles, targetFiles, { recursive: true });
  else mkdirSync(targetFiles, { recursive: true });

  const items = [];
  let totalBytes = 0;
  for (const absolute of walk(targetFiles)) {
    const stats = statSync(absolute);
    totalBytes += stats.size;
    items.push({
      path: relative(targetFiles, absolute).split('\\').join('/'),
      bytes: stats.size,
      sha256: await sha256File(absolute),
    });
  }

  const manifest = {
    app: 'invoice-ledger',
    mode: 'postgres',
    createdAt: new Date().toISOString(),
    database: { tables: counts, dumpSha256 },
    files: { count: items.length, bytes: totalBytes, items },
  };
  writeFileSync(join(target, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { dir: target, manifest };
}

/**
 * 恢复到目标 PostgreSQL（会执行迁移、清空业务表后写入）与目标原件目录。
 */
export async function restorePostgres({ backupDir, databaseUrl, storageDir, force = false }) {
  const source = resolve(backupDir);
  const manifestPath = join(source, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`备份目录缺少 manifest.json：${source}`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.mode !== 'postgres') throw new Error('该备份不是 PostgreSQL 备份');

  for (const table of PG_TABLES) {
    const expected = manifest.database.dumpSha256?.[table];
    if (!expected) throw new Error(`备份清单缺少表 ${table}`);
    const actual = await sha256File(join(source, 'data', `${table}.json`));
    if (actual !== expected) throw new Error(`表数据校验失败：${table}`);
  }

  const db = await PostgresDatabase.create({ connectionString: databaseUrl, ssl: false, maxConnections: 4 });
  try {
    await migrate(db, resolve('migrations/postgres'));
    const existing = await db.get('SELECT COUNT(*) AS total FROM invoices');
    if (Number(existing.total) > 0 && !force) {
      throw new Error('目标库已有发票数据，确认覆盖请加 --force');
    }
    await db.exec(`TRUNCATE ${PG_TABLES.join(', ')} CASCADE`);

    await db.transaction(async (tx) => {
      for (const table of PG_TABLES) {
        const rows = JSON.parse(readFileSync(join(source, 'data', `${table}.json`), 'utf8'));
        if (!rows.length) continue;
        const columns = Object.keys(rows[0]);
        const placeholders = columns.map(() => '?').join(', ');
        for (const row of rows) {
          await tx.run(
            `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`,
            columns.map((column) => row[column] ?? null),
          );
        }
      }
    });
  } finally {
    await db.close();
  }

  const targetFiles = resolve(storageDir);
  mkdirSync(targetFiles, { recursive: true });
  let restoredFiles = 0;
  for (const item of manifest.files.items) {
    const sourceFile = join(source, 'files', item.path);
    if (!existsSync(sourceFile)) throw new Error(`备份缺少原件：${item.path}`);
    const hash = await sha256File(sourceFile);
    if (hash !== item.sha256) throw new Error(`原件校验失败：${item.path}`);
    const targetFile = join(targetFiles, item.path);
    mkdirSync(join(targetFile, '..'), { recursive: true });
    cpSync(sourceFile, targetFile);
    restoredFiles += 1;
  }

  const verify = new pg.Client({ connectionString: databaseUrl });
  await verify.connect();
  const counts = {};
  try {
    for (const table of PG_TABLES) {
      counts[table] = (await verify.query(`SELECT COUNT(*)::int AS total FROM ${table}`)).rows[0].total;
    }
  } finally {
    await verify.end();
  }
  for (const table of PG_TABLES) {
    if (counts[table] !== manifest.database.tables[table]) {
      throw new Error(`恢复后记录数不一致：${table}（备份 ${manifest.database.tables[table]}，恢复 ${counts[table]}）`);
    }
  }

  return { counts, restoredFiles, createdAt: manifest.createdAt };
}
