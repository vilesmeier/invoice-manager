import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { AppConfig } from '../config.ts';
import type { Database } from './index.ts';
import { migrate, type MigrationResult } from './migrate.ts';
import { SqliteDatabase } from './sqlite.ts';

export function openDatabase(config: AppConfig): Database {
  if (config.db.driver !== 'sqlite') {
    throw new Error(`暂不支持的数据库驱动：${config.db.driver}`);
  }
  mkdirSync(dirname(config.db.sqlitePath), { recursive: true });
  return new SqliteDatabase(config.db.sqlitePath);
}

export function migrationsDirFor(config: AppConfig): string {
  return resolve(process.cwd(), 'migrations', config.db.driver);
}

export async function openAndMigrate(
  config: AppConfig,
): Promise<{ db: Database; migration: MigrationResult }> {
  const db = openDatabase(config);
  const migration = await migrate(db, migrationsDirFor(config));
  return { db, migration };
}
