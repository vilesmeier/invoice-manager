import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from './index.ts';

const MIGRATIONS_TABLE = `CREATE TABLE IF NOT EXISTS schema_migrations (
  name        TEXT PRIMARY KEY,
  checksum    TEXT NOT NULL,
  applied_at  TEXT NOT NULL
)`;

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

/**
 * 顺序执行 migrations/<dialect>/*.sql，已执行文件的校验和必须保持一致。
 * 每个文件在单独事务中执行，失败即回滚。
 */
export async function migrate(db: Database, migrationsDir: string): Promise<MigrationResult> {
  await db.exec(MIGRATIONS_TABLE);
  if (!existsSync(migrationsDir)) {
    throw new Error(`迁移目录不存在：${migrationsDir}`);
  }

  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    const existing = await db.get<{ checksum: string }>(
      'SELECT checksum FROM schema_migrations WHERE name = ?',
      [file],
    );
    if (existing) {
      if (existing.checksum !== checksum) {
        throw new Error(
          `迁移文件 ${file} 在已执行后被修改（校验和不一致）。请新增迁移文件而不是修改历史迁移。`,
        );
      }
      skipped.push(file);
      continue;
    }
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.run(
        'INSERT INTO schema_migrations (name, checksum, applied_at) VALUES (?, ?, ?)',
        [file, checksum, new Date().toISOString()],
      );
    });
    applied.push(file);
  }

  return { applied, skipped };
}
