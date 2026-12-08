import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { SqliteDatabase } from '../src/db/sqlite.ts';
import { migrate } from '../src/db/migrate.ts';
import { nowIso } from '../src/util/time.ts';

const workDir = mkdtempSync(join(resolve('tmp'), 'migration-test-'));
const oldMigrations = join(workDir, 'migrations');
mkdirSync(oldMigrations, { recursive: true });

after(() => {
  rmSync(workDir, { recursive: true, force: true });
});

test('旧 SQLite 库可增量升级到 0004 并保留原数据', async () => {
  const sourceDir = resolve('migrations', 'sqlite');
  const oldFiles = readdirSync(sourceDir)
    .filter((name) => name.endsWith('.sql') && name < '0004')
    .sort();
  assert.deepEqual(oldFiles, ['0001_init.sql', '0002_oidc.sql', '0003_phase3.sql']);
  for (const file of oldFiles) copyFileSync(join(sourceDir, file), join(oldMigrations, file));

  const db = new SqliteDatabase(join(workDir, 'old.db'));
  try {
    const first = await migrate(db, oldMigrations);
    assert.deepEqual(first.applied, oldFiles);

    const now = nowIso();
    await db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
      'migration-ws',
      '升级测试空间',
      now,
    ]);
    await db.run(
      'INSERT INTO projects (id, workspace_id, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ['migration-project', 'migration-ws', '升级测试项目', 'active', now, now],
    );
    await db.run(
      `INSERT INTO invoices
         (id, workspace_id, project_id, invoice_type, invoice_number, issue_date, total_cents,
          recognition_status, reimbursement_status, created_at, updated_at)
       VALUES (?, ?, ?, 'digital_normal', ?, '2025-03-18', 10600, 'confirmed', 'unreimbursed', ?, ?)`,
      ['migration-invoice', 'migration-ws', 'migration-project', '25312000000099000001', now, now],
    );

    copyFileSync(
      join(sourceDir, '0004_reimbursement_batches.sql'),
      join(oldMigrations, '0004_reimbursement_batches.sql'),
    );
    const second = await migrate(db, oldMigrations);
    assert.deepEqual(second.applied, ['0004_reimbursement_batches.sql']);
    assert.deepEqual(second.skipped, oldFiles);

    const tables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'reimbursement%' ORDER BY name",
    );
    assert.deepEqual(
      tables.map((row) => row.name),
      ['reimbursement_batch_events', 'reimbursement_batch_invoices', 'reimbursement_batches'],
    );
    const invoice = await db.get<{ total_cents: number }>(
      'SELECT total_cents FROM invoices WHERE id = ?',
      ['migration-invoice'],
    );
    assert.equal(Number(invoice?.total_cents), 10600);

    await db.run(
      `INSERT INTO reimbursement_batches
         (id, workspace_id, project_id, name, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'draft', ?, ?)`,
      ['migration-batch', 'migration-ws', 'migration-project', '升级后批次', now, now],
    );
    const batch = await db.get<{ status: string }>(
      'SELECT status FROM reimbursement_batches WHERE id = ?',
      ['migration-batch'],
    );
    assert.equal(batch?.status, 'draft');
  } finally {
    await db.close();
  }
});
