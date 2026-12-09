import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import type { AppConfig } from '../config.ts';
import type { Database } from '../db/index.ts';
import { ApiError, unauthorized } from '../domain/errors.ts';
import type { RecognitionQueue } from '../pdf/recognize.ts';
import { logger } from '../util/logger.ts';
import { attachAuth } from './auth.ts';
import { assistantRoutes } from './routes/assistant.ts';
import { authRoutes } from './routes/auth.ts';
import { invoiceRoutes } from './routes/invoices.ts';
import { mailRoutes } from './routes/mail.ts';
import { mcpRoutes } from './routes/mcp.ts';
import { tokenRoutes } from './routes/tokens.ts';
import { memberRoutes } from './routes/members.ts';
import { oidcRoutes } from './routes/oidc.ts';
import { projectRoutes } from './routes/projects.ts';
import { reimbursementBatchRoutes } from './routes/reimbursement-batches.ts';
import { systemRoutes } from './routes/system.ts';

export interface AppDependencies {
  config: AppConfig;
  db: Database;
  queue: RecognitionQueue;
}

export function createApp({ config, db, queue }: AppDependencies): Express {
  const app = express();
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-src 'self'; object-src 'self'; base-uri 'none'; form-action 'self'",
    );
    next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(attachAuth(db, config));

  // 公开：健康检查、登录
  app.use(systemRoutes(db, config));
  app.use('/api/auth', authRoutes(db, config));
  app.use('/api/auth/oidc', oidcRoutes(db, config));
  // MCP 只读接口使用 Bearer Token，独立于会话鉴权
  app.use('/api/mcp', mcpRoutes(db, config));

  // 其余 API 全部要求登录
  app.use('/api', (req, _res, next) => {
    if (req.path.startsWith('/auth/')) return next();
    if (!req.auth) throw unauthorized();
    next();
  });

  app.use('/api/invoices', invoiceRoutes(db, config, queue));
  app.use('/api/projects', projectRoutes(db));
  app.use('/api/reimbursement-batches', reimbursementBatchRoutes(db, config));
  app.use('/api/members', memberRoutes(db));
  app.use('/api/mail', mailRoutes(db, config, queue));
  app.use('/api/tokens', tokenRoutes(db));
  app.use('/api/assistant', assistantRoutes(db, config));

  app.use(express.static(config.publicDir, { index: false, maxAge: config.env === 'production' ? '1h' : 0 }));

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
    if (req.path.includes('.') || !(req.headers.accept ?? '').includes('text/html')) return next();
    const indexFile = join(config.publicDir, 'index.html');
    if (!existsSync(indexFile)) return next();
    res.sendFile(indexFile);
  });

  app.use((req: Request, res: Response) => {
    if (req.path.startsWith('/api/')) {
      res.status(404).json({ error: { code: 'not_found', message: '接口不存在' } });
      return;
    }
    res.status(404).send('Not Found');
  });

  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (error instanceof ApiError) {
      res.status(error.status).json({
        error: { code: error.code, message: error.message, details: error.details ?? null },
      });
      return;
    }
    if (error instanceof multer.MulterError) {
      const message =
        error.code === 'LIMIT_FILE_SIZE'
          ? `单个文件不能超过 ${Math.round(config.upload.maxFileBytes / 1024 / 1024)}MB`
          : error.code === 'LIMIT_FILE_COUNT'
            ? `单次最多上传 ${config.upload.maxFiles} 个文件`
            : `上传失败：${error.message}`;
      res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({
        error: { code: error.code, message },
      });
      return;
    }
    const status = (error as { status?: number })?.status;
    if (status === 413) {
      res.status(413).json({ error: { code: 'payload_too_large', message: '请求体过大' } });
      return;
    }
    if ((error as { type?: string })?.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'bad_json', message: '请求体不是合法 JSON' } });
      return;
    }
    logger.error('unhandled request error', {
      path: req.path,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    res.status(500).json({ error: { code: 'internal_error', message: '服务器内部错误' } });
  });

  return app;
}
