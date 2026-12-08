import { pathToFileURL } from 'node:url';
import type { Server } from 'node:http';
import type { AppConfig } from './config.ts';
import { loadConfig } from './config.ts';
import type { Database } from './db/index.ts';
import { openAndMigrate } from './db/open.ts';
import { bootstrap, type BootstrapResult } from './bootstrap.ts';
import { createApp } from './http/app.ts';
import { RecognitionQueue, ensureStorageDir } from './pdf/recognize.ts';
import { MailScheduler } from './mail/service.ts';
import { logger } from './util/logger.ts';

export interface Runtime {
  config: AppConfig;
  db: Database;
  queue: RecognitionQueue;
  server: Server;
  bootstrap: BootstrapResult;
}

export async function start(): Promise<Runtime> {
  const config = loadConfig();
  ensureStorageDir(config);

  const { db, migration } = await openAndMigrate(config);
  if (migration.applied.length) {
    logger.info('migrations applied', { files: migration.applied });
  }

  const boot = await bootstrap(db, config);
  for (const warning of boot.warnings) logger.warn(warning);

  const queue = new RecognitionQueue(db, config);
  const mailScheduler = new MailScheduler(db, config, queue);

  // 崩溃/重建后恢复：识别中的任务回到待处理，并重新入队
  await db.run("UPDATE invoices SET recognition_status = 'pending' WHERE recognition_status = 'recognizing'");
  const pending = await db.all<{ id: string; workspace_id: string }>(
    "SELECT id, workspace_id FROM invoices WHERE recognition_status = 'pending'",
  );
  for (const row of pending) {
    queue.enqueue({ workspaceId: row.workspace_id, invoiceId: row.id, trigger: 'upload' });
  }

  const app = createApp({ config, db, queue });
  const server = await new Promise<Server>((resolve, reject) => {
    const instance = app.listen(config.port, config.host, () => resolve(instance));
    instance.on('error', reject);
  });

  if (config.mail.schedulerEnabled) mailScheduler.start();

  logger.info('invoice-ledger started', {
    url: `http://${config.host}:${config.port}`,
    env: config.env,
    db: config.db.sqlitePath,
    storage: config.storageDir,
    authMode: config.auth.mode,
    ocr: config.ocr.enabled,
    vision: config.vision.enabled,
    recoveredPending: pending.length,
  });
  if (boot.adminCreated) {
    logger.info('使用初始管理员账号登录后请立即修改密码', { email: boot.adminEmail });
  }

  const shutdown = async (signal: string): Promise<void> => {
    logger.info('shutting down', { signal });
    mailScheduler.stop();
    server.close();
    await db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  return { config, db, queue, server, bootstrap: boot };
}

const entry = process.argv[1];
const isMain = entry ? pathToFileURL(entry).href === import.meta.url : false;
if (isMain) {
  start().catch((error: unknown) => {
    logger.error('failed to start', {
      message: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  });
}
