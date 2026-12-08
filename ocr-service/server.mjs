#!/usr/bin/env node
/**
 * 独立部署的本地中文 OCR 服务。
 *
 *   POST /ocr        multipart 字段 file（PDF 或 PNG/JPEG），返回文本、行与耗时
 *   GET  /healthz    健康检查（含引擎与语言）
 *
 * 环境变量：OCR_HOST、OCR_PORT、OCR_LANG、OCR_DPI、OCR_MAX_PAGES、
 *           OCR_TESSDATA、OCR_CACHE、OCR_MAX_UPLOAD_MB
 */
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import multer from 'multer';
import { createOcrEngine } from './lib/engine.mjs';

const MAX_UPLOAD_MB = Number(process.env.OCR_MAX_UPLOAD_MB ?? 20);

function isPdf(buffer) {
  return buffer.length > 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-';
}

function isPng(buffer) {
  return buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
}

function isJpeg(buffer) {
  return buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

export async function startOcrService(options = {}) {
  const host = options.host ?? process.env.OCR_HOST ?? '127.0.0.1';
  const port = Number(options.port ?? process.env.OCR_PORT ?? 8001);
  const engine = await createOcrEngine(options);

  const app = express();
  app.disable('x-powered-by');

  app.get('/healthz', (_req, res) => {
    res.json({
      status: 'ok',
      engine: 'tesseract.js',
      lang: engine.lang,
      dpi: engine.dpi,
      maxPages: engine.maxPages,
      time: new Date().toISOString(),
    });
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  });

  app.post('/ocr', upload.single('file'), async (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: { code: 'missing_file', message: '缺少 file 字段' } });
      return;
    }
    try {
      let result;
      if (isPdf(file.buffer)) {
        result = await engine.recognizePdf(file.buffer);
      } else if (isPng(file.buffer) || isJpeg(file.buffer)) {
        result = await engine.recognizeImage(file.buffer);
      } else {
        res.status(400).json({ error: { code: 'unsupported_type', message: '仅支持 PDF / PNG / JPEG' } });
        return;
      }
      res.json(result);
    } catch (error) {
      res.status(500).json({
        error: {
          code: 'ocr_failed',
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  });

  app.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    if (error?.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: { code: 'too_large', message: `文件超过 ${MAX_UPLOAD_MB}MB` } });
      return;
    }
    res.status(400).json({ error: { code: error?.code ?? 'bad_request', message: error?.message ?? '请求失败' } });
  });

  const server = app.listen(port, host);
  await once(server, 'listening');
  const actualPort = server.address()?.port ?? port;

  return {
    server,
    engine,
    port: actualPort,
    async close() {
      await new Promise((done) => server.close(() => done()));
      await engine.close();
    },
  };
}

const entry = process.argv[1];
const isMain = entry ? pathToFileURL(entry).href === import.meta.url : false;
if (isMain) {
  if (!existsSync(resolve(process.env.OCR_TESSDATA ?? 'tessdata'))) {
    console.warn('警告：未找到 tessdata 目录，首次识别会尝试下载语言数据');
  }
  const runtime = await startOcrService();
  console.log(`OCR 服务已启动：http://${process.env.OCR_HOST ?? '127.0.0.1'}:${runtime.port}/ocr`);
  const shutdown = async () => {
    await runtime.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}
