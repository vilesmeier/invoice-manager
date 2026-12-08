export type SqlValue = string | number | null;

export interface RunResult {
  changes: number;
}

/**
 * 数据库最小接口：SQLite 与 PostgreSQL 共用同一套调用方式。
 * SQL 中统一使用 `?` 占位符，PostgreSQL 适配层负责改写为 `$1..$n`。
 */
export interface Database {
  readonly dialect: 'sqlite' | 'postgres';
  all<T = Record<string, unknown>>(sql: string, params?: SqlValue[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: SqlValue[]): Promise<T | undefined>;
  run(sql: string, params?: SqlValue[]): Promise<RunResult>;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function isUniqueViolation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /UNIQUE constraint failed|duplicate key value violates unique constraint/i.test(message);
}

export function isForeignKeyViolation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /FOREIGN KEY constraint failed|violates foreign key constraint/i.test(message);
}
