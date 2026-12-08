import { Router, type Request, type Response } from 'express';
import type { AppConfig } from '../../config.ts';
import type { Database } from '../../db/index.ts';
import { AssistantService } from '../../assistant/service.ts';
import { badRequest } from '../../domain/errors.ts';
import { requireAuth } from '../auth.ts';

export function assistantRoutes(db: Database, config: AppConfig): Router {
  const router = Router();

  router.get('/status', async (req: Request, res: Response) => {
    requireAuth(req);
    res.json({
      enabled: config.assistant.enabled && Boolean(config.assistant.baseUrl) && Boolean(config.assistant.model),
      model: config.assistant.enabled ? config.assistant.model || null : null,
      fallbackAvailable: true,
    });
  });

  router.post('/chat', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message) throw badRequest('请输入问题');
    const service = new AssistantService(db, config, auth.workspaceId);
    const reply = await service.chat(message);
    res.json(reply);
  });

  return router;
}
