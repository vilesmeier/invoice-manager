import type { Database } from '../db/index.ts';
import { isUniqueViolation } from '../db/index.ts';
import { badRequest, conflict, notFound } from './errors.ts';
import type { ProjectSummary } from './summary.ts';
import { summarizeAllProjects } from './summary.ts';
import { newId, nowIso } from '../util/time.ts';

export interface ProjectDto {
  id: string;
  name: string;
  code: string | null;
  note: string | null;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
  summary?: Omit<ProjectSummary, 'projectId' | 'name' | 'status'>;
}

export interface ProjectRow {
  id: string;
  workspace_id: string;
  name: string;
  code: string | null;
  note: string | null;
  status: 'active' | 'archived';
  created_by: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

function normalizeName(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('项目名称必须是字符串');
  const name = value.trim();
  if (!name) throw badRequest('项目名称不能为空');
  if (name.length > 80) throw badRequest('项目名称不能超过 80 个字符');
  return name;
}

function normalizeOptional(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw badRequest(`${field}必须是字符串`);
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) throw badRequest(`${field}不能超过 ${max} 个字符`);
  return text;
}

export function toProjectDto(row: ProjectRow): ProjectDto {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    note: row.note,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listProjects(
  db: Database,
  workspaceId: string,
  options: { includeArchived?: boolean } = {},
): Promise<ProjectDto[]> {
  const rows = await db.all<ProjectRow>(
    `SELECT * FROM projects
      WHERE workspace_id = ? ${options.includeArchived ? '' : "AND status = 'active'"}
      ORDER BY status ASC, created_at ASC`,
    [workspaceId],
  );
  const summaries = await summarizeAllProjects(db, workspaceId);
  const summaryById = new Map(summaries.map((summary) => [summary.projectId, summary]));
  return rows.map((row) => {
    const summary = summaryById.get(row.id);
    const dto = toProjectDto(row);
    if (summary) {
      dto.summary = {
        invoiceCount: summary.invoiceCount,
        totalCents: summary.totalCents,
        registeredCents: summary.registeredCents,
        pendingArrivalCents: summary.pendingArrivalCents,
        arrivedCents: summary.arrivedCents,
        statusCounts: summary.statusCounts,
      };
    }
    return dto;
  });
}

export async function getProject(
  db: Database,
  workspaceId: string,
  projectId: string,
): Promise<ProjectDto | null> {
  const row = await db.get<ProjectRow>('SELECT * FROM projects WHERE workspace_id = ? AND id = ?', [
    workspaceId,
    projectId,
  ]);
  return row ? toProjectDto(row) : null;
}

export async function createProject(
  db: Database,
  workspaceId: string,
  userId: string,
  input: { name?: unknown; code?: unknown; note?: unknown },
): Promise<ProjectDto> {
  const name = normalizeName(input.name);
  const code = normalizeOptional(input.code, '项目编号', 40);
  const note = normalizeOptional(input.note, '项目备注', 500);
  const id = newId();
  const now = nowIso();
  try {
    await db.run(
      `INSERT INTO projects (id, workspace_id, name, code, note, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      [id, workspaceId, name, code, note, userId, now, now],
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict(`已存在同名项目「${name}」，请换一个名称`);
    }
    throw error;
  }
  return {
    id,
    name,
    code,
    note,
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };
}

export async function updateProject(
  db: Database,
  workspaceId: string,
  projectId: string,
  input: { name?: unknown; code?: unknown; note?: unknown },
): Promise<ProjectDto> {
  const existing = await db.get<ProjectRow>(
    'SELECT * FROM projects WHERE workspace_id = ? AND id = ?',
    [workspaceId, projectId],
  );
  if (!existing) throw notFound('项目不存在');
  if (existing.status === 'archived') throw badRequest('已归档项目不能修改');

  const name = input.name === undefined ? existing.name : normalizeName(input.name);
  const code = input.code === undefined ? existing.code : normalizeOptional(input.code, '项目编号', 40);
  const note = input.note === undefined ? existing.note : normalizeOptional(input.note, '项目备注', 500);
  try {
    await db.run(
      'UPDATE projects SET name = ?, code = ?, note = ?, updated_at = ? WHERE workspace_id = ? AND id = ?',
      [name, code, note, nowIso(), workspaceId, projectId],
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict(`已存在同名项目「${name}」，请换一个名称`);
    }
    throw error;
  }
  const updated = await getProject(db, workspaceId, projectId);
  if (!updated) throw notFound('项目不存在');
  return updated;
}

export async function setProjectArchived(
  db: Database,
  workspaceId: string,
  projectId: string,
  archived: boolean,
): Promise<ProjectDto> {
  const existing = await db.get<ProjectRow>(
    'SELECT * FROM projects WHERE workspace_id = ? AND id = ?',
    [workspaceId, projectId],
  );
  if (!existing) throw notFound('项目不存在');
  if (existing.status === 'archived' && !archived) {
    throw conflict('归档项目不支持恢复，请新建项目');
  }
  if (archived) {
    await db.run(
      "UPDATE projects SET status = 'archived', archived_at = ?, updated_at = ? WHERE workspace_id = ? AND id = ?",
      [nowIso(), nowIso(), workspaceId, projectId],
    );
  }
  const updated = await getProject(db, workspaceId, projectId);
  if (!updated) throw notFound('项目不存在');
  return updated;
}

/** 归类时校验目标项目：必须属于当前工作空间且未归档。 */
export async function assertAssignableProject(
  db: Database,
  workspaceId: string,
  projectId: string,
): Promise<void> {
  const row = await db.get<{ status: string }>(
    'SELECT status FROM projects WHERE workspace_id = ? AND id = ?',
    [workspaceId, projectId],
  );
  if (!row) throw badRequest('目标项目不存在或不属于当前工作空间');
  if (row.status !== 'active') throw badRequest('目标项目已归档，不能继续归类');
}
