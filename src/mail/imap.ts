import { ImapFlow } from 'imapflow';
import { logger } from '../util/logger.ts';

export interface MailConnection {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
}

export interface MailboxInfo {
  folder: string;
  uidValidity: string;
  uidNext: number;
  exists: number;
}

export interface FetchedMessage {
  uid: number;
  source: Buffer;
  subject: string | null;
  from: string | null;
  messageId: string | null;
  date: string | null;
}

function createClient(connection: MailConnection): ImapFlow {
  return new ImapFlow({
    host: connection.host,
    port: connection.port,
    secure: connection.secure,
    auth: { user: connection.username, pass: connection.password },
    logger: false,
    // 只读同步：关闭客户端自动设置 \Seen 的行为
    disableAutoIdle: false,
    tls: connection.secure ? { rejectUnauthorized: false } : undefined,
  });
}

/** 测试连接并返回邮箱基本信息；全程只读。 */
export async function testMailConnection(
  connection: MailConnection,
  folder: string,
): Promise<MailboxInfo> {
  const client = createClient(connection);
  await client.connect();
  try {
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      if (!client.mailbox) throw new Error(`文件夹不存在：${folder}`);
      return {
        folder,
        uidValidity: String(client.mailbox.uidValidity),
        uidNext: Number(client.mailbox.uidNext),
        exists: Number(client.mailbox.exists),
      };
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => undefined);
  }
}

/**
 * 以只读方式拉取 UID 区间内的邮件（含完整 MIME 源）。
 * 使用 BODY.PEEK（imapflow 在 readOnly 邮箱下的默认行为），不会改变已读状态。
 */
export async function fetchMessages(
  connection: MailConnection,
  folder: string,
  options: {
    startUid: number;
    maxMessages: number;
    minDate?: string | null;
    onMailbox?: (info: MailboxInfo) => Promise<void> | void;
    onMessage: (message: FetchedMessage) => Promise<void>;
  },
): Promise<{ mailbox: MailboxInfo; processed: number; lastUid: number }> {
  const client = createClient(connection);
  await client.connect();
  try {
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      if (!client.mailbox) throw new Error(`文件夹不存在：${folder}`);
      const mailbox: MailboxInfo = {
        folder,
        uidValidity: String(client.mailbox.uidValidity),
        uidNext: Number(client.mailbox.uidNext),
        exists: Number(client.mailbox.exists),
      };
      await options.onMailbox?.(mailbox);

      const startUid = Math.max(1, options.startUid);
      if (startUid >= mailbox.uidNext) {
        return { mailbox, processed: 0, lastUid: startUid - 1 };
      }

      let processed = 0;
      let lastUid = startUid - 1;
      const range = `${startUid}:*`;
      for await (const raw of client.fetch(
        range,
        { uid: true, envelope: true, source: true },
        { uid: true },
      )) {
        if (processed >= options.maxMessages) break;
        const uid = Number(raw.uid);
        if (!Number.isFinite(uid) || uid < startUid) continue;
        const envelope = raw.envelope;
        const date = envelope?.date instanceof Date ? envelope.date.toISOString() : null;
        if (options.minDate && date && date < options.minDate) {
          lastUid = Math.max(lastUid, uid);
          continue;
        }
        const sender = envelope?.from?.[0];
        await options.onMessage({
          uid,
          source: Buffer.isBuffer(raw.source) ? raw.source : Buffer.from(raw.source ?? ''),
          subject: envelope?.subject ?? null,
          from: sender ? (sender.address ?? sender.name ?? null) : null,
          messageId: envelope?.messageId ?? null,
          date,
        });
        processed += 1;
        lastUid = Math.max(lastUid, uid);
      }
      return { mailbox, processed, lastUid };
    } finally {
      lock.release();
    }
  } catch (error) {
    logger.warn('imap fetch failed', {
      folder,
      message: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    await client.logout().catch(() => undefined);
  }
}
