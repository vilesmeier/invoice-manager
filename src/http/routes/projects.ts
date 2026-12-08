import { Router, type Request, type Response } from 'express';
import type { Database } from '../../db/index.ts';
import { badRequest, notFound } from '../../domain/errors.ts';
import {
  createProject,
  getProject,
  listProjects,
  setProjectArchived,
  updateProject,
} from '../../domain/projects.ts';
import { summarizeProject } from '../../domain/summary.ts';
import { requireAdmin, requireAuth } from '../auth.ts';
import { param } from '../params.ts';

export function projectRoutes(db: Database): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const includeArchived = req.query.includeArchived === '1';
    res.json({ items: await listProjects(db, auth.workspaceId, { includeArchived }) });
  });

  router.post('/', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const project = await createProject(db, auth.workspaceId, auth.user.id, req.body ?? {});
    res.status(201).json(project);
  });

  router.get('/:id', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const project = await getProject(db, auth.workspaceId, param(req, 'id'));
    if (!project) throw notFound('项目不存在');
    const summary = await summarizeProject(db, auth.workspaceId, project.id);
    res.json({ project, summary });
  });

  router.patch('/:id', async (req: Request, res: Response) => {
    const auth = requireAuth(req);
    const project = await updateProject(db, auth.workspaceId, param(req, 'id'), req.body ?? {});
    res.json(project);
  });

  router.post('/:id/archive', async (req: Request, res: Response) => {
    const auth = requireAdmin(req);
    const project = await setProjectArchived(db, auth.workspaceId, param(req, 'id'), true);
    const summary = await summarizeProject(db, auth.workspaceId, project.id);
    res.json({ project, summary });
  });

  router.delete('/:id', async (req: Request, res: Response) => {
    requireAdmin(req);
    throw badRequest('首版不支持删除项目，请使用归档');
  });

  return router;
}
