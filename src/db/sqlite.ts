import { DatabaseSync } from 'node:sqlite';
import type { Database, RunResult, SqlValue } from './index.ts';

function normalizeParams(params: SqlValue[] = []): SqlValue[] {
  return params.map((value) => {
    if (value === undefined) return null;
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new Error(`SQL 参数包含非有限数字：${value}`);
    }
    return value;
  });
}

export class SqliteDatabase implements Database {
  readonly dialect = 'sqlite' as const;
  #db: DatabaseSync;
  #txDepth = 0;

  constructor(filename: string) {
    this.#db = new DatabaseSync(filename);
    this.#db.exec('PRAGMA foreign_keys = ON');
    this.#db.exec('PRAGMA busy_timeout = 5000');
    this.#db.exec('PRAGMA journal_mode = WAL');
    this.#db.exec('PRAGMA synchronous = NORMAL');
  }

  async all<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    return this.#db.prepare(sql).all(...normalizeParams(params)) as T[];
  }

  async get<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): Promise<T | undefined> {
    return this.#db.prepare(sql).get(...normalizeParams(params)) as T | undefined;
  }

  async run(sql: string, params: SqlValue[] = []): Promise<RunResult> {
    const result = this.#db.prepare(sql).run(...normalizeParams(params));
    return { changes: Number(result.changes ?? 0) };
  }

  async exec(sql: string): Promise<void> {
    this.#db.exec(sql);
  }

  async transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T> {
    if (this.#txDepth > 0) {
      return fn(this);
    }
    this.#db.exec('BEGIN IMMEDIATE');
    this.#txDepth += 1;
    try {
      const result = await fn(this);
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.#db.exec('ROLLBACK');
      } catch {
        // 回滚失败时保留原始错误
      }
      throw error;
    } finally {
      this.#txDepth -= 1;
    }
  }

  async close(): Promise<void> {
    this.#db.close();
  }
}
