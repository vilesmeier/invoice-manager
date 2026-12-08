#!/usr/bin/env node
/**
 * 在 Gitea 上发布 Release（body 取自 docs/releases/<tag>.md）。
 *
 * 用法：
 *   $env:GITEA_TOKEN = '...'        # Gitea → 设置 → 应用 → 生成令牌（需 repo 写权限）
 *   node scripts/publish-release.mjs v0.3.0
 *
 * 可选环境变量：GITEA_URL（默认 https://gitea.mistdock.party）、GITEA_OWNER、GITEA_REPO
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const tag = process.argv[2] ?? process.env.RELEASE_TAG ?? 'v0.3.0';
const token = process.env.GITEA_TOKEN ?? '';
const base = (process.env.GITEA_URL ?? 'https://gitea.mistdock.party').replace(/\/$/, '');
const owner = process.env.GITEA_OWNER ?? 'MaoChenbin';
const repo = process.env.GITEA_REPO ?? 'invoice-manager';
const api = `${base}/api/v1`;

if (!token) {
  console.error('缺少 GITEA_TOKEN。请先在 Gitea「设置 → 应用 → 生成令牌」创建带 repo 权限的令牌。');
  process.exit(1);
}

const notesPath = resolve('docs/releases', `${tag}.md`);
if (!existsSync(notesPath)) {
  console.error(`找不到发布说明：${notesPath}`);
  process.exit(1);
}
const body = readFileSync(notesPath, 'utf8');
const titleLine = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
const name = titleLine ?? `${tag} 发布`;

const headers = {
  authorization: `token ${token}`,
  accept: 'application/json',
  'content-type': 'application/json',
};

const existing = await fetch(`${api}/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`, {
  headers: { authorization: `token ${token}`, accept: 'application/json' },
});
if (existing.ok) {
  const data = await existing.json();
  console.log(`Release ${tag} 已存在：${data.html_url}`);
  process.exit(0);
}

const response = await fetch(`${api}/repos/${owner}/${repo}/releases`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ tag_name: tag, name, body, draft: false, prerelease: false }),
});
const text = await response.text();
if (!response.ok) {
  console.error(`发布失败：HTTP ${response.status} ${text.slice(0, 300)}`);
  process.exit(1);
}
const release = JSON.parse(text);
console.log(`已发布：${release.html_url}`);
