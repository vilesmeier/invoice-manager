#!/usr/bin/env node
/**
 * 本地演示用 IMAP 服务器（hoodiecrow + nodemailer MailComposer）。
 * 仅用于开发/验收：内存存储，重启即清空。
 *
 * 用法：node scripts/dev-imap.mjs [端口]
 * 账号：testuser / testpass，邮箱文件夹 INBOX
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const hoodiecrow = require('hoodiecrow-imap');
const MailComposer = require('nodemailer/lib/mail-composer');

const port = Number(process.argv[2] ?? 1143);
const server = hoodiecrow({ users: { testuser: { password: 'testpass' } } });
server.listen(port, '127.0.0.1', () => {
  console.log(`演示 IMAP 服务器：127.0.0.1:${port}（testuser / testpass）`);
});

async function append(subject, files) {
  const raw = await new MailComposer({
    from: 'finance@example.com',
    to: 'ledger@example.com',
    subject,
    text: `演示邮件：${subject}`,
    attachments: files.map((file) => ({
      filename: file,
      content: readFileSync(resolve('samples', file)),
      contentType: 'application/pdf',
    })),
  })
    .compile()
    .build();
  server.appendMessage('INBOX', [], false, raw.toString('binary'));
  console.log(`已投递：${subject}`);
}

await append('3 月餐费发票', ['digital-normal-catering.pdf']);
await append('转发：3 月餐费发票', ['digital-normal-catering.pdf']);
await append('杭州出差住宿发票', ['vat-electronic-normal-hotel.pdf']);
await append('团建餐饮发票（新票）', ['duplicate-race-b.pdf']);

process.on('SIGINT', () => {
  server.close(() => process.exit(0));
});
setInterval(() => undefined, 60_000).unref();
