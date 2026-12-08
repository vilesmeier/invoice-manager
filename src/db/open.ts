import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { AppConfig } from '../config.ts';
import type { Database } from './index.ts';
import { migrate, type MigrationResult } from './migrate.ts';
import { PostgresDatabase } from './postgres.ts';
import { SqliteDatabase } from './sqlite.ts';

export async function openDatabase(config: AppConfig): Promise<Database> {
  if (config.db.driver === 'postgres') {
    return PostgresDatabase.create({
      connectionString: config.db.postgres.url,
      ssl: config.db.postgres.ssl,
      maxConnections: config.db.postgres.maxConnections,
    });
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
  const db = await openDatabase(config);
  const migration = await migrate(db, migrationsDirFor(config));
  return { db, migration };
}
