import { Pool, type PoolClient } from 'pg';
import type { Database, RunResult, SqlValue } from './index.ts';

/**
 * 把 SQL 中的 `?` 占位符改写为 PostgreSQL 的 `$n`。
 * 跳过单引号字符串与双引号标识符中的问号。
 */
export function toPostgresPlaceholders(sql: string): string {
  let result = '';
  let index = 0;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i]!;
    if (quote) {
      result += char;
      if (char === quote) {
        if (sql[i + 1] === quote) {
          result += sql[i + 1];
          i += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      result += char;
      continue;
    }
    if (char === '?') {
      index += 1;
      result += `$${index}`;
      continue;
    }
    result += char;
  }
  return result;
}

export interface PostgresOptions {
  connectionString: string;
  ssl: boolean;
  maxConnections: number;
}

export class PostgresDatabase implements Database {
  readonly dialect = 'postgres' as const;
  #pool: Pool;
  #client: PoolClient | null;
  #ownsPool: boolean;

  constructor(pool: Pool, client: PoolClient | null = null, ownsPool = false) {
    this.#pool = pool;
    this.#client = client;
    this.#ownsPool = ownsPool;
  }

  static async create(options: PostgresOptions): Promise<PostgresDatabase> {
    const pool = new Pool({
      connectionString: options.connectionString,
      max: Math.max(1, options.maxConnections),
      ssl: options.ssl ? { rejectUnauthorized: false } : undefined,
      application_name: 'invoice-ledger',
    });
    const instance = new PostgresDatabase(pool, null, true);
    await instance.all('SELECT 1 AS ok');
    return instance;
  }

  #executor(): Pool | PoolClient {
    return this.#client ?? this.#pool;
  }

  async all<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    const result = await this.#executor().query(toPostgresPlaceholders(sql), params as unknown[]);
    return result.rows as T[];
  }

  async get<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): Promise<T | undefined> {
    const result = await this.#executor().query(toPostgresPlaceholders(sql), params as unknown[]);
    return result.rows[0] as T | undefined;
  }

  async run(sql: string, params: SqlValue[] = []): Promise<RunResult> {
    const result = await this.#executor().query(toPostgresPlaceholders(sql), params as unknown[]);
    return { changes: result.rowCount ?? 0 };
  }

  async exec(sql: string): Promise<void> {
    // 不带参数时 node-postgres 使用简单查询协议，支持一次执行多条语句
    await this.#executor().query(sql);
  }

  async transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T> {
    if (this.#client) return fn(this);
    const client = await this.#pool.connect();
    const tx = new PostgresDatabase(this.#pool, client, false);
    try {
      await client.query('BEGIN');
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // 保留原始错误
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    if (this.#client) {
      this.#client.release();
      this.#client = null;
      return;
    }
    if (this.#ownsPool) await this.#pool.end();
  }
}
