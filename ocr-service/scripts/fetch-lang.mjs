#!/usr/bin/env node
/**
 * 下载 tesseract 中文语言数据到 ocr-service/tessdata。
 * 用法：node scripts/fetch-lang.mjs [语言...]
 */
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';

const here = dirname(fileURLToPath(import.meta.url));
const targetDir = resolve(here, '..', 'tessdata');
const base = process.env.TESSDATA_BASE ?? 'https://tessdata.projectnaptha.com/4.0.0';
const langs = process.argv.slice(2).length ? process.argv.slice(2) : ['chi_sim'];

mkdirSync(targetDir, { recursive: true });

for (const lang of langs) {
  const file = join(targetDir, `${lang}.traineddata.gz`);
  if (existsSync(file)) {
    console.log(`已存在：${file}`);
    continue;
  }
  const url = `${base}/${lang}.traineddata.gz`;
  console.log(`下载 ${url}`);
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`下载失败：HTTP ${response.status}`);
  }
  await pipeline(response.body, createWriteStream(file));
  console.log(`完成：${file}`);
}
