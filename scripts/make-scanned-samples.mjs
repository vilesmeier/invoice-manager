#!/usr/bin/env node
/**
 * 生成「扫描件」样本：把文本型发票渲染成图片，再嵌入新的 PDF（无文字层）。
 * 用于验证扫描件 OCR（DeepSeek OCR API）、前导零、红字负数与同票不同文件查重。
 *
 * 依赖：pdfjs-dist、@napi-rs/canvas、pdfkit
 * 用法：node scripts/make-scanned-samples.mjs
 */
import { createHash } from 'node:crypto';
import { copyFileSync, createWriteStream, existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, DOMMatrix, ImageData, Path2D } from '@napi-rs/canvas';
import PDFDocument from 'pdfkit';

globalThis.Path2D = Path2D;
globalThis.DOMMatrix = DOMMatrix;
globalThis.ImageData = ImageData;
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const here = dirname(fileURLToPath(import.meta.url));
const samplesDir = resolve(here, '..', 'samples');

async function renderFirstPageToPng(pdfPath, scale) {
  const data = new Uint8Array(readFileSync(pdfPath));
  const doc = await pdfjs.getDocument({ data, verbosity: 0, isEvalSupported: false }).promise;
  const page = await doc.getPage(1);
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport, canvas }).promise;
  const png = canvas.toBuffer('image/png');
  await doc.destroy();
  return png;
}

function embedImageAsPdf(png, outPath) {
  return new Promise((done, fail) => {
    const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: '合成扫描件样本' } });
    const stream = createWriteStream(outPath);
    doc.pipe(stream);
    doc.image(png, 0, 0, { width: 595.28, height: 841.89 });
    doc.end();
    stream.on('finish', done);
    stream.on('error', fail);
  });
}

const jobs = [
  { source: 'digital-normal-catering.pdf', target: 'scanned-catering.pdf', scale: 2.0 },
  { source: 'digital-normal-catering.pdf', target: 'scanned-catering-v2.pdf', scale: 2.15 },
  { source: 'digital-special-red.pdf', target: 'scanned-red.pdf', scale: 2.0 },
  { source: 'digital-normal-leading-zero.pdf', target: 'scanned-leading-zero.pdf', scale: 2.0 },
];

for (const job of jobs) {
  const source = resolve(samplesDir, job.source);
  if (!existsSync(source)) {
    console.error(`缺少源文件：${source}（先运行 npm run samples）`);
    process.exit(1);
  }
  const png = await renderFirstPageToPng(source, job.scale);
  const target = resolve(samplesDir, job.target);
  await embedImageAsPdf(png, target);
  const bytes = readFileSync(target);
  const digest = createHash('sha256').update(bytes).digest('hex');
  console.log(`生成 ${job.target}（${bytes.length} 字节，sha256 ${digest.slice(0, 12)}…）`);
}

const duplicate = resolve(samplesDir, 'scanned-catering.pdf');
if (existsSync(duplicate)) {
  copyFileSync(duplicate, resolve(samplesDir, 'scanned-catering-copy.pdf'));
  console.log('生成 scanned-catering-copy.pdf（与 scanned-catering.pdf 字节相同）');
}

console.log('扫描件样本生成完成');
