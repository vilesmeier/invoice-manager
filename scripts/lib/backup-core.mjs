import { createHash } from 'node:crypto';
import {
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function sha256File(path) {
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
 * 备份 = SQLite 一致性快照（VACUUM INTO）+ 原件目录复制 + 校验清单。
 * 数据库与原件分开存放，恢复时按清单逐一校验 SHA-256。
 */
export async function createBackup({ sqlitePath, storageDir, outDir }) {
  const target = resolve(outDir);
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });

  if (!existsSync(sqlitePath)) throw new Error(`数据库不存在：${sqlitePath}`);
  const dbTarget = join(target, 'invoice.db');
  const db = new DatabaseSync(sqlitePath);
  let invoiceCount = 0;
  let fileCount = 0;
  let batchCount = 0;
  try {
    invoiceCount = Number(db.prepare('SELECT COUNT(*) AS total FROM invoices').get()?.total ?? 0);
    fileCount = Number(db.prepare('SELECT COUNT(*) AS total FROM invoice_files').get()?.total ?? 0);
    const hasBatchTable = db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'reimbursement_batches'")
      .get();
    batchCount = hasBatchTable
      ? Number(db.prepare('SELECT COUNT(*) AS total FROM reimbursement_batches').get()?.total ?? 0)
      : 0;
    const escaped = dbTarget.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
  } finally {
    db.close();
  }

  const sourceFiles = resolve(storageDir);
  const targetFiles = join(target, 'files');
  if (existsSync(sourceFiles)) {
    cpSync(sourceFiles, targetFiles, { recursive: true });
  } else {
    mkdirSync(targetFiles, { recursive: true });
  }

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
    version: '0.1.0',
    createdAt: new Date().toISOString(),
    database: {
      file: 'invoice.db',
      bytes: statSync(dbTarget).size,
      sha256: await sha256File(dbTarget),
      invoiceCount,
      fileCount,
      batchCount,
    },
    files: { count: items.length, bytes: totalBytes, items },
  };
  writeFileSync(join(target, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { dir: target, manifest };
}

export async function restoreBackup({ backupDir, dataDir, filesDir, force = false }) {
  const source = resolve(backupDir);
  const manifestPath = join(source, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`备份目录缺少 manifest.json：${source}`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

  const dbTarget = join(resolve(dataDir), 'invoice.db');
  const filesTarget = resolve(filesDir);
  if (existsSync(dbTarget) && !force) {
    throw new Error(`目标数据库已存在：${dbTarget}。如确认覆盖请加 --force`);
  }

  const sourceDb = join(source, 'invoice.db');
  const dbHash = await sha256File(sourceDb);
  if (dbHash !== manifest.database.sha256) {
    throw new Error('数据库备份校验失败：SHA-256 不一致，备份可能已损坏');
  }

  mkdirSync(resolve(dataDir), { recursive: true });
  mkdirSync(filesTarget, { recursive: true });
  cpSync(sourceDb, dbTarget);

  const restoredDb = new DatabaseSync(dbTarget, { readOnly: true });
  let batchCount = 0;
  try {
    const hasBatchTable = restoredDb
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'reimbursement_batches'")
      .get();
    batchCount = hasBatchTable
      ? Number(restoredDb.prepare('SELECT COUNT(*) AS total FROM reimbursement_batches').get()?.total ?? 0)
      : 0;
  } finally {
    restoredDb.close();
  }

  let restoredFiles = 0;
  for (const item of manifest.files.items) {
    const sourceFile = join(source, 'files', item.path);
    if (!existsSync(sourceFile)) throw new Error(`备份缺少原件：${item.path}`);
    const hash = await sha256File(sourceFile);
    if (hash !== item.sha256) throw new Error(`原件校验失败：${item.path}`);
    const targetFile = join(filesTarget, item.path);
    mkdirSync(join(targetFile, '..'), { recursive: true });
    cpSync(sourceFile, targetFile);
    restoredFiles += 1;
  }

  return {
    database: dbTarget,
    files: filesTarget,
    invoiceCount: manifest.database.invoiceCount,
    batchCount,
    restoredFiles,
    createdBy: manifest.createdAt,
  };
}
