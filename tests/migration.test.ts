import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { SqliteDatabase } from '../src/db/sqlite.ts';
import { migrate } from '../src/db/migrate.ts';
import { nowIso } from '../src/util/time.ts';
import { summarizeProject } from '../src/domain/summary.ts';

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

test('旧库增量升级到 0005 保留历史单票到账且只计一次', async () => {
  const upgradeDir = join(workDir, 'migrations-0005');
  mkdirSync(upgradeDir, { recursive: true });
  const sourceDir = resolve('migrations', 'sqlite');
  for (const file of ['0001_init.sql', '0002_oidc.sql', '0003_phase3.sql', '0004_reimbursement_batches.sql']) {
    copyFileSync(join(sourceDir, file), join(upgradeDir, file));
  }
  const db = new SqliteDatabase(join(workDir, 'old-0005.db'));
  try {
    const first = await migrate(db, upgradeDir);
    assert.deepEqual(first.applied, [
      '0001_init.sql',
      '0002_oidc.sql',
      '0003_phase3.sql',
      '0004_reimbursement_batches.sql',
    ]);
    const now = nowIso();
    await db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
      'migration-0005-ws',
      '0005 升级空间',
      now,
    ]);
    await db.run(
      'INSERT INTO projects (id, workspace_id, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ['migration-0005-project', 'migration-0005-ws', '0005 升级项目', 'active', now, now],
    );
    await db.run(
      `INSERT INTO invoices
         (id, workspace_id, project_id, invoice_type, invoice_number, issue_date, total_cents,
          recognition_status, reimbursement_status, reimbursed_amount_cents, reimbursement_date,
          arrival_date, arrived_amount_cents, created_at, updated_at)
       VALUES (?, ?, ?, 'digital_normal', ?, '2025-03-18', 10600,
               'confirmed', 'received', 10600, '2025-03-19', '2025-03-25', 10600, ?, ?)`,
      [
        'migration-0005-invoice',
        'migration-0005-ws',
        'migration-0005-project',
        '25312000000099000005',
        now,
        now,
      ],
    );
    copyFileSync(
      join(sourceDir, '0005_batch_arrivals.sql'),
      join(upgradeDir, '0005_batch_arrivals.sql'),
    );
    const second = await migrate(db, upgradeDir);
    assert.deepEqual(second.applied, ['0005_batch_arrivals.sql']);
    assert.deepEqual(second.skipped, [
      '0001_init.sql',
      '0002_oidc.sql',
      '0003_phase3.sql',
      '0004_reimbursement_batches.sql',
    ]);

    const tables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'reimbursement%' ORDER BY name",
    );
    assert.deepEqual(
      tables.map((row) => row.name),
      [
        'reimbursement_batch_arrival_allocations',
        'reimbursement_batch_arrivals',
        'reimbursement_batch_events',
        'reimbursement_batch_invoices',
        'reimbursement_batches',
      ],
    );
    const invoice = await db.get<{
      arrived_amount_cents: number;
      reimbursed_amount_cents: number;
      reimbursement_status: string;
    }>(
      'SELECT arrived_amount_cents, reimbursed_amount_cents, reimbursement_status FROM invoices WHERE id = ?',
      ['migration-0005-invoice'],
    );
    assert.equal(Number(invoice?.arrived_amount_cents), 10600);
    assert.equal(Number(invoice?.reimbursed_amount_cents), 10600);
    assert.equal(invoice?.reimbursement_status, 'received');

    const summary = await summarizeProject(db, 'migration-0005-ws', 'migration-0005-project');
    assert.equal(summary?.registeredCents, 10600);
    assert.equal(summary?.arrivedCents, 10600);
    assert.equal(summary?.pendingArrivalCents, 0);
  } finally {
    await db.close();
  }
});
