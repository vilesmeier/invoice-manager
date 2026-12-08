#!/usr/bin/env node
/**
 * 下载 tesseract 中文语言数据到 ocr-service/tessdata。
 * 用法：node scripts/fetch-lang.mjs [语言...]
 *
 * 可靠性约定：
 * - 已有文件先做 gzip 完整性校验，通过才复用（避免把截断包当成已下载）。
 * - 缺失或截断时先下载到同目录临时文件，gzip 校验通过后再原子替换目标文件。
 * - 下载失败 / 中途断开时清理临时文件，目标路径不会留下半成品。
 *
 * 环境变量：
 *   TESSDATA_BASE  下载基地址，默认 https://tessdata.projectnaptha.com/4.0.0
 *   TESSDATA_DIR   目标目录，默认 ocr-service/tessdata
 */
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const targetDir = resolve(process.env.TESSDATA_DIR ?? resolve(here, '..', 'tessdata'));
const base = process.env.TESSDATA_BASE ?? 'https://tessdata.projectnaptha.com/4.0.0';
const langs = process.argv.slice(2).length ? process.argv.slice(2) : ['chi_sim'];

mkdirSync(targetDir, { recursive: true });

function discard() {
  return new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
}

/**
 * 按 gzip 流完整解压一遍，校验 magic、CRC 与原始长度。
 * 返回 false 表示文件缺失或内容损坏；权限等 IO 错误继续抛出。
 */
async function gzipIsComplete(file) {
  try {
    await pipeline(createReadStream(file), createGunzip(), discard());
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    if (['EACCES', 'EPERM', 'EISDIR'].includes(error?.code)) throw error;
    return false;
  }
}

function targetPath(lang) {
  return join(targetDir, `${lang}.traineddata.gz`);
}

function temporaryPath(lang) {
  const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  return join(targetDir, `.${lang}.traineddata.gz.${suffix}.tmp`);
}

async function downloadLanguage(lang) {
  const url = `${base}/${lang}.traineddata.gz`;
  const file = targetPath(lang);
  const temporary = temporaryPath(lang);

  if (existsSync(file)) {
    if (await gzipIsComplete(file)) {
      console.log(`已存在且校验通过：${file}`);
      return;
    }
    console.log(`已存在但校验失败（可能被截断），将重新下载：${file}`);
    rmSync(file, { force: true });
  }

  console.log(`下载 ${url}`);
  try {
    const response = await fetch(url, { headers: { 'accept-encoding': 'identity' } });
    if (!response.ok || !response.body) {
      throw new Error(`下载失败：HTTP ${response.status}`);
    }
    await pipeline(response.body, createWriteStream(temporary, { flags: 'wx' }));
    if (!(await gzipIsComplete(temporary))) {
      throw new Error(`下载内容不是完整的 gzip：${url}`);
    }
    renameSync(temporary, file);
    console.log(`完成：${file}`);
  } finally {
    rmSync(temporary, { force: true });
  }
}

let failed = 0;
for (const lang of langs) {
  if (!/^[A-Za-z0-9_]+$/.test(lang)) {
    failed += 1;
    console.error(`失败：非法语言代码 ${JSON.stringify(lang)}`);
    continue;
  }
  try {
    await downloadLanguage(lang);
  } catch (error) {
    failed += 1;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`失败：${lang}：${message}`);
  }
}

if (failed > 0) {
  process.exitCode = 1;
}
