import { simpleParser } from 'mailparser';
import type { AppConfig } from '../config.ts';
import type { Database } from '../db/index.ts';
import { isUniqueViolation } from '../db/index.ts';
import type { RecognitionQueue } from '../pdf/recognize.ts';
import { badRequest, notFound } from '../domain/errors.ts';
import { ingestPdf } from '../domain/ingest.ts';
import { decryptSecret, encryptSecret } from './crypto.ts';
import { fetchMessages, testMailConnection, type MailConnection } from './imap.ts';
import { logger } from '../util/logger.ts';
import { newId, nowIso } from '../util/time.ts';

export interface MailAccountRow {
  id: string;
  workspace_id: string;
  host: string;
  port: number;
  secure: number;
  username: string;
  password_cipher: string;
  folder: string;
  enabled: number;
  status: string;
  last_error: string | null;
  interval_minutes: number;
  start_mode: 'now' | 'days' | 'all';
  start_days: number | null;
  last_sync_at: string | null;
  next_sync_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface MailAccountInput {
  host?: unknown;
  port?: unknown;
  secure?: unknown;
  username?: unknown;
  password?: unknown;
  folder?: unknown;
  intervalMinutes?: unknown;
  startMode?: unknown;
  startDays?: unknown;
}

const activeSyncs = new Set<string>();

function text(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim()) throw badRequest(`${field}不能为空`);
  return value.trim().slice(0, max);
}

function normalizeInput(input: MailAccountInput, config: AppConfig): {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string | null;
  folder: string;
  intervalMinutes: number;
  startMode: 'now' | 'days' | 'all';
  startDays: number | null;
} {
  const host = text(input.host, 'IMAP 服务器', 200);
  const port = Number(input.port ?? (input.secure === false ? 143 : 993));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw badRequest('端口不合法');
  const secure = input.secure === undefined ? true : Boolean(input.secure);
  const username = text(input.username, '用户名', 200);
  const password = typeof input.password === 'string' && input.password ? input.password : null;
  const folder = input.folder === undefined || input.folder === '' ? 'INBOX' : text(input.folder, '文件夹', 200);
  const intervalMinutes = Number(input.intervalMinutes ?? config.mail.defaultIntervalMinutes);
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 1440) {
    throw badRequest('同步间隔需在 5–1440 分钟之间');
  }
  const rawMode = typeof input.startMode === 'string' ? input.startMode : 'now';
  if (rawMode !== 'now' && rawMode !== 'days' && rawMode !== 'all') throw badRequest('同步起点不合法');
  const startMode = rawMode;
  let startDays: number | null = null;
  if (startMode === 'days') {
    startDays = Number(input.startDays ?? 7);
    if (!Number.isInteger(startDays) || startDays < 1 || startDays > 365) {
      throw badRequest('回看天数需在 1–365 之间');
    }
  }
  return { host, port, secure, username, password, folder, intervalMinutes, startMode, startDays };
}

export async function getMailAccount(db: Database, workspaceId: string): Promise<MailAccountRow | null> {
  return (
    (await db.get<MailAccountRow>('SELECT * FROM mail_accounts WHERE workspace_id = ?', [workspaceId])) ?? null
  );
}

export function toAccountDto(row: MailAccountRow | null): Record<string, unknown> | null {
  if (!row) return null;
  return {
    id: row.id,
    host: row.host,
    port: row.port,
    secure: row.secure === 1,
    username: row.username,
    folder: row.folder,
    enabled: row.enabled === 1,
    status: row.status,
    lastError: row.last_error,
    intervalMinutes: row.interval_minutes,
    startMode: row.start_mode,
    startDays: row.start_days,
    lastSyncAt: row.last_sync_at,
    nextSyncAt: row.next_sync_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function testConnection(config: AppConfig, input: MailAccountInput): Promise<Record<string, unknown>> {
  const normalized = normalizeInput({ ...input, password: input.password ?? 'x' }, config);
  if (!normalized.password) throw badRequest('请填写密码');
  const info = await testMailConnection(
    {
      host: normalized.host,
      port: normalized.port,
      secure: normalized.secure,
      username: normalized.username,
      password: normalized.password,
    },
    normalized.folder,
  );
  return { ok: true, ...info };
}

export async function saveMailAccount(
  db: Database,
  config: AppConfig,
  workspaceId: string,
  userId: string,
  input: MailAccountInput,
): Promise<MailAccountRow> {
  if (!config.mail.credentialKey) {
    throw badRequest('未配置 MAIL_CREDENTIAL_KEY，无法安全保存邮箱密码');
  }
  const normalized = normalizeInput({ ...input, password: input.password ?? 'x' }, config);
  if (!normalized.password) throw badRequest('请填写邮箱密码或授权码');

  const existing = await getMailAccount(db, workspaceId);
  const now = nowIso();
  const cipher = encryptSecret(normalized.password, config.mail.credentialKey);

  if (existing) {
    await db.run(
      `UPDATE mail_accounts SET host=?, port=?, secure=?, username=?, password_cipher=?, folder=?,
              interval_minutes=?, start_mode=?, start_days=?, status='idle', last_error=NULL,
              next_sync_at=?, updated_at=? WHERE id=?`,
      [
        normalized.host,
        normalized.port,
        normalized.secure ? 1 : 0,
        normalized.username,
        cipher,
        normalized.folder,
        normalized.intervalMinutes,
        normalized.startMode,
        normalized.startDays,
        now,
        now,
        existing.id,
      ],
    );
  } else {
    await db.run(
      `INSERT INTO mail_accounts (id, workspace_id, host, port, secure, username, password_cipher, folder,
              enabled, status, interval_minutes, start_mode, start_days, next_sync_at, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'idle', ?, ?, ?, ?, ?, ?, ?)`,
      [
        newId(),
        workspaceId,
        normalized.host,
        normalized.port,
        normalized.secure ? 1 : 0,
        normalized.username,
        cipher,
        normalized.folder,
        normalized.intervalMinutes,
        normalized.startMode,
        normalized.startDays,
        now,
        userId,
        now,
        now,
      ],
    );
  }
  const row = await getMailAccount(db, workspaceId);
  if (!row) throw new Error('保存邮箱配置失败');
  return row;
}

export async function setMailAccountEnabled(
  db: Database,
  workspaceId: string,
  enabled: boolean,
): Promise<void> {
  const account = await getMailAccount(db, workspaceId);
  if (!account) throw notFound('尚未配置邮箱');
  await db.run(
    'UPDATE mail_accounts SET enabled = ?, status = ?, next_sync_at = ?, last_error = NULL, updated_at = ? WHERE id = ?',
    [enabled ? 1 : 0, enabled ? 'idle' : account.status, enabled ? nowIso() : null, nowIso(), account.id],
  );
}

export async function updateMailSchedule(
  db: Database,
  workspaceId: string,
  input: { intervalMinutes?: unknown },
): Promise<void> {
  const account = await getMailAccount(db, workspaceId);
  if (!account) throw notFound('尚未配置邮箱');
  const interval = Number(input.intervalMinutes ?? account.interval_minutes);
  if (!Number.isInteger(interval) || interval < 5 || interval > 1440) {
    throw badRequest('同步间隔需在 5–1440 分钟之间');
  }
  await db.run('UPDATE mail_accounts SET interval_minutes = ?, updated_at = ? WHERE id = ?', [
    interval,
    nowIso(),
    account.id,
  ]);
}

export async function listMailMessages(
  db: Database,
  workspaceId: string,
  options: { page?: number; pageSize?: number } = {},
): Promise<{ items: Array<Record<string, unknown>>; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 20));
  const totalRow = await db.get<{ total: number }>(
    'SELECT COUNT(*) AS total FROM mail_messages WHERE workspace_id = ?',
    [workspaceId],
  );
  const rows = await db.all<{
    id: string;
    uid: number;
    folder: string;
    subject: string | null;
    from_address: string | null;
    sent_at: string | null;
    status: string;
    attachment_count: number;
    imported_count: number;
    skipped_count: number;
    failed_count: number;
    created_at: string;
  }>(
    `SELECT id, uid, folder, subject, from_address, sent_at, status, attachment_count,
            imported_count, skipped_count, failed_count, created_at
       FROM mail_messages WHERE workspace_id = ?
      ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [workspaceId, pageSize, (page - 1) * pageSize],
  );
  const ids = rows.map((row) => row.id);
  const attachments = ids.length
    ? await db.all<{
        id: string;
        message_id: string;
        filename: string | null;
        status: string;
        error: string | null;
        invoice_id: string | null;
        size_bytes: number | null;
      }>(
        `SELECT id, message_id, filename, status, error, invoice_id, size_bytes
           FROM mail_attachments WHERE message_id IN (${ids.map(() => '?').join(',')})
          ORDER BY created_at ASC`,
        ids,
      )
    : [];
  const byMessage = new Map<string, typeof attachments>();
  for (const attachment of attachments) {
    const list = byMessage.get(attachment.message_id) ?? [];
    list.push(attachment);
    byMessage.set(attachment.message_id, list);
  }
  return {
    total: Number(totalRow?.total ?? 0),
    page,
    pageSize,
    items: rows.map((row) => ({
      id: row.id,
      uid: Number(row.uid),
      folder: row.folder,
      subject: row.subject,
      from: row.from_address,
      sentAt: row.sent_at,
      status: row.status,
      attachmentCount: Number(row.attachment_count),
      importedCount: Number(row.imported_count),
      skippedCount: Number(row.skipped_count),
      failedCount: Number(row.failed_count),
      createdAt: row.created_at,
      attachments: (byMessage.get(row.id) ?? []).map((attachment) => ({
        id: attachment.id,
        filename: attachment.filename,
        status: attachment.status,
        error: attachment.error,
        invoiceId: attachment.invoice_id,
        sizeBytes: attachment.size_bytes === null ? null : Number(attachment.size_bytes),
      })),
    })),
  };
}

function isPdfAttachment(attachment: { contentType?: string; filename?: string; content: Buffer }): boolean {
  const type = (attachment.contentType ?? '').toLowerCase();
  const name = (attachment.filename ?? '').toLowerCase();
  if (type === 'application/pdf' || name.endsWith('.pdf')) {
    return attachment.content.subarray(0, 5).toString('latin1') === '%PDF-';
  }
  return attachment.content.subarray(0, 5).toString('latin1') === '%PDF-';
}

async function processMessage(
  db: Database,
  config: AppConfig,
  queue: RecognitionQueue,
  account: MailAccountRow,
  mailbox: { uidValidity: string },
  message: { uid: number; source: Buffer; subject: string | null; from: string | null; messageId: string | null; date: string | null },
): Promise<{ imported: number; skipped: number; failed: number } | null> {
  const existing = await db.get<{ id: string }>(
    'SELECT id FROM mail_messages WHERE account_id = ? AND folder = ? AND uidvalidity = ? AND uid = ?',
    [account.id, account.folder, mailbox.uidValidity, message.uid],
  );
  if (existing) return null;

  const parsed = await simpleParser(message.source);
  const attachments = parsed.attachments ?? [];
  const pdfAttachments = attachments.filter((attachment) => isPdfAttachment(attachment));

  const messageId = newId();
  const now = nowIso();
  try {
    await db.run(
      `INSERT INTO mail_messages (id, workspace_id, account_id, folder, uidvalidity, uid, message_id,
              subject, from_address, sent_at, attachment_count, imported_count, skipped_count, failed_count, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 'imported', ?)`,
      [
        messageId,
        account.workspace_id,
        account.id,
        account.folder,
        mailbox.uidValidity,
        message.uid,
        message.messageId,
        message.subject ?? parsed.subject ?? null,
        message.from ?? parsed.from?.value?.[0]?.address ?? null,
        message.date,
        attachments.length,
        now,
      ],
    );
  } catch (error) {
    if (isUniqueViolation(error)) return null;
    throw error;
  }

  let imported = 0;
  let skipped = Math.max(0, attachments.length - pdfAttachments.length);
  let failed = 0;

  for (const [index, attachment] of pdfAttachments.entries()) {
    const partId = `pdf:${index}`;
    const filename = attachment.filename ?? `attachment-${index + 1}.pdf`;
    const attachmentId = newId();
    await db.run(
      `INSERT INTO mail_attachments (id, workspace_id, message_id, part_id, filename, content_type,
              size_bytes, status, attempts, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'failed', 0, ?, ?)`,
      [
        attachmentId,
        account.workspace_id,
        messageId,
        partId,
        filename,
        attachment.contentType ?? 'application/pdf',
        attachment.size,
        now,
        now,
      ],
    );

    try {
      if (attachment.size > config.mail.maxAttachmentBytes) {
        throw new Error(`附件超过 ${Math.round(config.mail.maxAttachmentBytes / 1024 / 1024)}MB 限制`);
      }
      const result = await ingestPdf(db, config, queue, {
        workspaceId: account.workspace_id,
        userId: account.created_by ?? 'system',
        actorName: '邮箱导入',
        buffer: attachment.content,
        originalName: filename,
        source: 'email',
        sourceMeta: {
          accountId: account.id,
          folder: account.folder,
          uid: message.uid,
          messageId: message.messageId,
          subject: message.subject,
          from: message.from,
          sentAt: message.date,
          attachment: filename,
        },
      });
      if (result.status === 'accepted') {
        imported += 1;
        await db.run(
          "UPDATE mail_attachments SET status='imported', invoice_id=?, sha256=?, size_bytes=?, error=NULL, updated_at=? WHERE id=?",
          [result.invoiceId ?? null, result.sha256 ?? null, result.sizeBytes ?? null, nowIso(), attachmentId],
        );
      } else if (result.status === 'duplicate') {
        skipped += 1;
        await db.run(
          "UPDATE mail_attachments SET status='duplicate', invoice_id=?, sha256=?, size_bytes=?, error=?, updated_at=? WHERE id=?",
          [
            result.duplicateInvoiceId ?? null,
            result.sha256 ?? null,
            result.sizeBytes ?? null,
            '该附件与已有原件完全相同（SHA-256 重复）',
            nowIso(),
            attachmentId,
          ],
        );
      } else {
        failed += 1;
        await db.run(
          "UPDATE mail_attachments SET status='failed', error=?, size_bytes=?, updated_at=? WHERE id=?",
          [result.message ?? '导入失败', result.sizeBytes ?? null, nowIso(), attachmentId],
        );
      }
    } catch (error) {
      failed += 1;
      await db.run(
        "UPDATE mail_attachments SET status='failed', error=?, updated_at=? WHERE id=?",
        [error instanceof Error ? error.message : String(error), nowIso(), attachmentId],
      );
    }
  }

  const status = failed > 0 && imported === 0 && skipped === 0
    ? 'failed'
    : failed > 0
      ? 'partial'
      : imported > 0
        ? 'imported'
        : 'skipped';
  await db.run(
    'UPDATE mail_messages SET imported_count=?, skipped_count=?, failed_count=?, status=? WHERE id=?',
    [imported, skipped, failed, status, messageId],
  );
  return { imported, skipped, failed };
}

async function markSyncError(db: Database, accountId: string, message: string): Promise<void> {
  await db.run(
    "UPDATE mail_accounts SET status='error', last_error=?, next_sync_at=?, updated_at=? WHERE id=?",
    [message.slice(0, 500), new Date(Date.now() + 5 * 60 * 1000).toISOString(), nowIso(), accountId],
  );
}

/** 执行一次邮箱同步；同一账号不会并发执行。 */
export async function runMailSync(
  db: Database,
  config: AppConfig,
  queue: RecognitionQueue,
  accountId: string,
): Promise<{ processed: number; imported: number; skipped: number; failed: number } | null> {
  if (activeSyncs.has(accountId)) return null;
  const account = await db.get<MailAccountRow>('SELECT * FROM mail_accounts WHERE id = ?', [accountId]);
  if (!account) return null;

  activeSyncs.add(accountId);
  const startedAt = nowIso();
  await db.run("UPDATE mail_accounts SET status='syncing', last_error=NULL WHERE id=?", [accountId]);

  let imported = 0;
  let skipped = 0;
  let failed = 0;
  try {
    const password = decryptSecret(account.password_cipher, config.mail.credentialKey);
    const connection: MailConnection = {
      host: account.host,
      port: account.port,
      secure: account.secure === 1,
      username: account.username,
      password,
    };
    const mailbox = await testMailConnection(connection, account.folder);
    const state = await db.get<{ uidvalidity: string; last_uid: number }>(
      'SELECT uidvalidity, last_uid FROM mail_sync_state WHERE account_id = ? AND folder = ?',
      [accountId, account.folder],
    );

    let startUid: number;
    let baseline: number | null = null;
    if (state && state.uidvalidity === mailbox.uidValidity) {
      startUid = Number(state.last_uid) + 1;
    } else {
      startUid = account.start_mode === 'now' ? mailbox.uidNext : 1;
      baseline = startUid - 1;
      await db.run(
        `INSERT INTO mail_sync_state (account_id, folder, uidvalidity, last_uid, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (account_id, folder) DO UPDATE SET uidvalidity=excluded.uidvalidity,
           last_uid=excluded.last_uid, updated_at=excluded.updated_at`,
        [accountId, account.folder, mailbox.uidValidity, baseline, startedAt],
      );
    }

    const minDate =
      account.start_mode === 'days' && account.start_days
        ? new Date(Date.now() - account.start_days * 24 * 60 * 60 * 1000).toISOString()
        : null;

    const result = await fetchMessages(connection, account.folder, {
      startUid,
      maxMessages: config.mail.maxMessagesPerSync,
      minDate,
      onMailbox: async (info) => {
        if (info.uidValidity !== mailbox.uidValidity) {
          throw new Error('同步期间 UIDVALIDITY 发生变化，请稍后重试');
        }
      },
      onMessage: async (message) => {
        const counts = await processMessage(db, config, queue, account, mailbox, message);
        if (counts) {
          imported += counts.imported;
          skipped += counts.skipped;
          failed += counts.failed;
        }
        await db.run(
          'UPDATE mail_sync_state SET last_uid = ?, updated_at = ? WHERE account_id = ? AND folder = ?',
          [message.uid, nowIso(), accountId, account.folder],
        );
      },
    });

    const next = new Date(Date.now() + account.interval_minutes * 60 * 1000).toISOString();
    await db.run(
      "UPDATE mail_accounts SET status='idle', last_error=NULL, last_sync_at=?, next_sync_at=?, updated_at=? WHERE id=?",
      [nowIso(), next, nowIso(), accountId],
    );
    logger.info('mail sync finished', {
      accountId,
      processed: result.processed,
      imported,
      skipped,
      failed,
      uidValidity: mailbox.uidValidity,
    });
    return { processed: result.processed, imported, skipped, failed };
  } catch (error) {
    await markSyncError(db, accountId, error instanceof Error ? error.message : String(error));
    logger.warn('mail sync failed', {
      accountId,
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  } finally {
    activeSyncs.delete(accountId);
  }
}

export async function retryMailAttachment(
  db: Database,
  config: AppConfig,
  queue: RecognitionQueue,
  workspaceId: string,
  attachmentId: string,
): Promise<Record<string, unknown>> {
  const row = await db.get<{
    id: string;
    message_id: string;
    part_id: string;
    filename: string | null;
    status: string;
    attempts: number;
    uid: number;
    uidvalidity: string;
    folder: string;
    account_id: string;
  }>(
    `SELECT a.id, a.message_id, a.part_id, a.filename, a.status, a.attempts,
            m.uid, m.uidvalidity, m.folder, m.account_id
       FROM mail_attachments a
       JOIN mail_messages m ON m.id = a.message_id
      WHERE a.workspace_id = ? AND a.id = ?`,
    [workspaceId, attachmentId],
  );
  if (!row) throw notFound('附件记录不存在');
  if (row.status !== 'failed') throw badRequest('只有失败的附件可以重试');

  const account = await db.get<MailAccountRow>('SELECT * FROM mail_accounts WHERE id = ?', [row.account_id]);
  if (!account) throw notFound('邮箱配置不存在');
  const password = decryptSecret(account.password_cipher, config.mail.credentialKey);
  const connection: MailConnection = {
    host: account.host,
    port: account.port,
    secure: account.secure === 1,
    username: account.username,
    password,
  };

  let pdfIndex = Number.parseInt(row.part_id.replace('pdf:', ''), 10);
  if (!Number.isInteger(pdfIndex) || pdfIndex < 0) pdfIndex = 0;

  let matched: { content: Buffer; filename?: string } | null = null;
  await fetchMessages(connection, row.folder, {
    startUid: row.uid,
    maxMessages: 1,
    onMessage: async (message) => {
      if (message.uid !== row.uid) return;
      const parsed = await simpleParser(message.source);
      const pdfs = (parsed.attachments ?? []).filter((attachment) => isPdfAttachment(attachment));
      matched = pdfs[pdfIndex] ?? null;
    },
  });

  if (!matched) {
    await db.run(
      "UPDATE mail_attachments SET error=?, attempts=attempts+1, updated_at=? WHERE id=?",
      ['重新下载时未找到该 PDF 附件', nowIso(), attachmentId],
    );
    throw badRequest('重新下载时未找到该 PDF 附件');
  }

  const attachment = matched as { content: Buffer; filename?: string };
  const result = await ingestPdf(db, config, queue, {
    workspaceId,
    userId: account.created_by ?? 'system',
    actorName: '邮箱导入重试',
    buffer: attachment.content,
    originalName: attachment.filename ?? row.filename ?? 'attachment.pdf',
    source: 'email',
    sourceMeta: { accountId: account.id, folder: row.folder, uid: row.uid, retry: true },
  });

  const status = result.status === 'accepted' ? 'imported' : result.status === 'duplicate' ? 'duplicate' : 'failed';
  await db.run(
    `UPDATE mail_attachments SET status=?, invoice_id=?, sha256=?, size_bytes=?, error=?, attempts=attempts+1, updated_at=?
      WHERE id=?`,
    [
      status,
      result.status === 'accepted' ? (result.invoiceId ?? null) : (result.duplicateInvoiceId ?? null),
      result.sha256 ?? null,
      result.sizeBytes ?? null,
      result.status === 'accepted' ? null : (result.message ?? null),
      nowIso(),
      attachmentId,
    ],
  );
  return { status, invoiceId: result.invoiceId ?? null, message: result.message ?? null };
}

/** 进程内调度器：每分钟检查到期账号；暂停（enabled=0）的账号不会被调度。 */
export class MailScheduler {
  #db: Database;
  #config: AppConfig;
  #queue: RecognitionQueue;
  #timer: NodeJS.Timeout | null = null;
  #running = false;

  constructor(db: Database, config: AppConfig, queue: RecognitionQueue) {
    this.#db = db;
    this.#config = config;
    this.#queue = queue;
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.tick(), 60_000);
    this.#timer.unref();
    void this.tick();
  }

  stop(): void {
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  async tick(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      const accounts = await this.#db.all<{ id: string }>(
        `SELECT id FROM mail_accounts
          WHERE enabled = 1 AND status <> 'syncing'
            AND (next_sync_at IS NULL OR next_sync_at <= ?)`,
        [nowIso()],
      );
      for (const account of accounts) {
        await runMailSync(this.#db, this.#config, this.#queue, account.id);
      }
    } catch (error) {
      logger.warn('mail scheduler tick failed', {
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.#running = false;
    }
  }
}
