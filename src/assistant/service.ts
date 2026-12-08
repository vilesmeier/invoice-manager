import type { AppConfig } from '../config.ts';
import type { Database } from '../db/index.ts';
import { findFuzzyDuplicates } from '../domain/dedupe.ts';
import { getInvoiceDetail, listInvoices, type RecognitionStatus } from '../domain/invoices.ts';
import { listProjects } from '../domain/projects.ts';
import { summarizeAllProjects, summarizeProject } from '../domain/summary.ts';
import type { ReimbursementStatus } from '../domain/reimbursement.ts';
import { formatCents } from '../domain/money.ts';
import { logger } from '../util/logger.ts';

export interface AssistantLink {
  type: 'invoice' | 'project';
  id: string;
  label: string;
  url: string;
}

export interface ProjectSuggestion {
  projectId: string;
  name: string;
  score: number;
  reasons: string[];
  url: string;
}

export interface AssistantToolResult {
  data: Record<string, unknown>;
  links: AssistantLink[];
  suggestions?: ProjectSuggestion[];
}

export interface AssistantReply {
  answer: string;
  links: AssistantLink[];
  mode: 'model' | 'fallback';
  toolCalls: Array<{ name: string; arguments: Record<string, unknown> }>;
  suggestions?: ProjectSuggestion[];
  warnings: string[];
}

interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<AssistantToolResult>;
}

function asString(args: Record<string, unknown>, key: string, max = 200): string | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new Error(`参数 ${key} 必须是字符串`);
  return value.slice(0, max);
}

function asInt(args: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`参数 ${key} 需在 ${min}–${max} 之间`);
  }
  return parsed;
}

function asDate(args: Record<string, unknown>, key: string): string | undefined {
  const value = asString(args, key, 10);
  if (!value) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`参数 ${key} 必须是 YYYY-MM-DD`);
  return value;
}

function invoiceLink(config: AppConfig, id: string, number: string | null): AssistantLink {
  return {
    type: 'invoice',
    id,
    label: number ? `发票 ${number}` : `发票 ${id.slice(0, 8)}`,
    url: `${config.appBaseUrl}/#/invoices/${id}`,
  };
}

function projectLink(config: AppConfig, id: string, name: string): AssistantLink {
  return {
    type: 'project',
    id,
    label: `项目「${name}」`,
    url: `${config.appBaseUrl}/#/projects/${id}`,
  };
}

function compactInvoice(config: AppConfig, item: {
  id: string;
  invoiceNumber: string | null;
  issueDate: string | null;
  sellerName: string | null;
  totalCents: number | null;
  reimbursementStatus: string;
  recognitionStatus: string;
}): Record<string, unknown> {
  return {
    id: item.id,
    invoiceNumber: item.invoiceNumber,
    issueDate: item.issueDate,
    sellerName: item.sellerName,
    totalYuan: item.totalCents === null ? null : formatCents(item.totalCents),
    reimbursementStatus: item.reimbursementStatus,
    recognitionStatus: item.recognitionStatus,
    url: `${config.appBaseUrl}/#/invoices/${item.id}`,
  };
}

const RECOGNITION_VALUES: string[] = ['pending', 'recognizing', 'needs_review', 'confirmed', 'failed'];
const REIMBURSEMENT_VALUES: string[] = ['unreimbursed', 'reimbursed', 'received'];

function toTokens(text: string): string[] {
  const normalized = text.toLowerCase();
  const tokens = new Set<string>();
  for (const word of normalized.split(/[\s,，。;；:：/\\()（）【】\[\]-]+/)) {
    if (word.length >= 2) tokens.add(word);
  }
  const cjk = normalized.replace(/[^\u4e00-\u9fa5]/g, '');
  for (let index = 0; index < cjk.length - 1; index += 1) tokens.add(cjk.slice(index, index + 2));
  return [...tokens].filter((token) => token.length >= 2);
}

export class AssistantService {
  #db: Database;
  #config: AppConfig;
  #workspaceId: string;

  constructor(db: Database, config: AppConfig, workspaceId: string) {
    this.#db = db;
    this.#config = config;
    this.#workspaceId = workspaceId;
  }

  #tools(): ToolDefinition[] {
    const db = this.#db;
    const config = this.#config;
    const workspaceId = this.#workspaceId;

    return [
      {
        name: 'search_invoices',
        description: '按关键词、项目、状态与日期范围搜索发票（只读）',
        parameters: {
          type: 'object',
          properties: {
            q: { type: 'string', description: '票号 / 销方 / 购方 / 备注关键词' },
            projectId: { type: 'string' },
            recognitionStatus: { type: 'string', description: '逗号分隔的识别状态' },
            reimbursementStatus: { type: 'string', description: '逗号分隔的报销状态' },
            issueDateFrom: { type: 'string', description: 'YYYY-MM-DD' },
            issueDateTo: { type: 'string', description: 'YYYY-MM-DD' },
            page: { type: 'integer', minimum: 1 },
            pageSize: { type: 'integer', minimum: 1, maximum: 50 },
          },
          additionalProperties: false,
        },
        execute: async (args) => {
          const recognition = asString(args, 'recognitionStatus')
            ?.split(',')
            .filter((value) => RECOGNITION_VALUES.includes(value)) as RecognitionStatus[] | undefined;
          const reimbursement = asString(args, 'reimbursementStatus')
            ?.split(',')
            .filter((value): value is ReimbursementStatus => REIMBURSEMENT_VALUES.includes(value));
          const result = await listInvoices(db, workspaceId, {
            q: asString(args, 'q', 100),
            projectId: asString(args, 'projectId', 64),
            recognitionStatus: recognition,
            reimbursementStatus: reimbursement,
            issueDateFrom: asDate(args, 'issueDateFrom'),
            issueDateTo: asDate(args, 'issueDateTo'),
            page: asInt(args, 'page', 1, 1000) ?? 1,
            pageSize: asInt(args, 'pageSize', 1, 50) ?? 20,
          });
          return {
            data: {
              total: result.total,
              page: result.page,
              pageSize: result.pageSize,
              items: result.items.map((item) => compactInvoice(config, item)),
            },
            links: result.items.map((item) => invoiceLink(config, item.id, item.invoiceNumber)),
          };
        },
      },
      {
        name: 'get_invoice',
        description: '按发票 ID 获取详情（只读）',
        parameters: {
          type: 'object',
          properties: { invoiceId: { type: 'string' } },
          required: ['invoiceId'],
          additionalProperties: false,
        },
        execute: async (args) => {
          const invoiceId = asString(args, 'invoiceId', 64);
          if (!invoiceId) throw new Error('缺少 invoiceId');
          const detail = await getInvoiceDetail(db, workspaceId, invoiceId);
          if (!detail) throw new Error('发票不存在');
          return {
            data: {
              id: detail.id,
              invoiceNumber: detail.invoiceNumber,
              issueDate: detail.issueDate,
              sellerName: detail.sellerName,
              totalYuan: detail.totalCents === null ? null : formatCents(detail.totalCents),
              recognitionStatus: detail.recognitionStatus,
              reimbursementStatus: detail.reimbursementStatus,
              reimbursementStatusLabel: detail.reimbursementStatusLabel,
              projectName: detail.projectName,
              items: detail.items.map((item) => ({
                name: item.name,
                amountYuan: item.amountCents === null ? null : formatCents(item.amountCents),
              })),
              url: `${config.appBaseUrl}/#/invoices/${detail.id}`,
            },
            links: [invoiceLink(config, detail.id, detail.invoiceNumber)],
          };
        },
      },
      {
        name: 'pending_arrivals',
        description: '查询已登记报销、等待到账的发票与合计金额（只读）',
        parameters: {
          type: 'object',
          properties: { projectId: { type: 'string' } },
          additionalProperties: false,
        },
        execute: async (args) => {
          const projectId = asString(args, 'projectId', 64);
          const result = await listInvoices(db, workspaceId, {
            reimbursementStatus: ['reimbursed'],
            projectId,
            page: 1,
            pageSize: 100,
          });
          const totalCents = result.items.reduce((sum, item) => sum + (item.reimbursedAmountCents ?? 0), 0);
          return {
            data: {
              count: result.total,
              pendingArrivalYuan: formatCents(totalCents),
              items: result.items.map((item) => ({
                id: item.id,
                invoiceNumber: item.invoiceNumber,
                sellerName: item.sellerName,
                projectName: item.projectName,
                reimbursedAmountYuan:
                  item.reimbursedAmountCents === null ? null : formatCents(item.reimbursedAmountCents),
                reimbursementDate: item.reimbursementDate,
                url: `${config.appBaseUrl}/#/invoices/${item.id}`,
              })),
            },
            links: result.items
              .slice(0, 10)
              .map((item) => invoiceLink(config, item.id, item.invoiceNumber)),
          };
        },
      },
      {
        name: 'project_summary',
        description: '查询单个项目或全部项目的票面、已登记报销、待到账与实际到账汇总（只读）',
        parameters: {
          type: 'object',
          properties: { projectId: { type: 'string' } },
          additionalProperties: false,
        },
        execute: async (args) => {
          const projectId = asString(args, 'projectId', 64);
          if (projectId) {
            const summary = await summarizeProject(db, workspaceId, projectId);
            if (!summary) throw new Error('项目不存在');
            return {
              data: {
                projectId: summary.projectId,
                name: summary.name,
                invoiceCount: summary.invoiceCount,
                totalYuan: formatCents(summary.totalCents),
                registeredYuan: formatCents(summary.registeredCents),
                pendingArrivalYuan: formatCents(summary.pendingArrivalCents),
                arrivedYuan: formatCents(summary.arrivedCents),
                statusCounts: summary.statusCounts,
              },
              links: [projectLink(config, projectId, summary.name)],
            };
          }
          const summaries = await summarizeAllProjects(db, workspaceId);
          return {
            data: {
              items: summaries.map((summary) => ({
                projectId: summary.projectId,
                name: summary.name,
                invoiceCount: summary.invoiceCount,
                totalYuan: formatCents(summary.totalCents),
                pendingArrivalYuan: formatCents(summary.pendingArrivalCents),
                arrivedYuan: formatCents(summary.arrivedCents),
                url: `${config.appBaseUrl}/#/projects/${summary.projectId}`,
              })),
            },
            links: summaries
              .filter((summary) => summary.projectId)
              .slice(0, 10)
              .map((summary) => projectLink(config, summary.projectId as string, summary.name)),
          };
        },
      },
      {
        name: 'explain_duplicates',
        description: '解释某张发票为何疑似重复（只读）',
        parameters: {
          type: 'object',
          properties: { invoiceId: { type: 'string' } },
          required: ['invoiceId'],
          additionalProperties: false,
        },
        execute: async (args) => {
          const invoiceId = asString(args, 'invoiceId', 64);
          if (!invoiceId) throw new Error('缺少 invoiceId');
          const detail = await getInvoiceDetail(db, workspaceId, invoiceId);
          if (!detail) throw new Error('发票不存在');
          const suspects = await findFuzzyDuplicates(
            db,
            workspaceId,
            {
              sellerName: detail.sellerName,
              sellerTaxId: detail.sellerTaxId,
              issueDate: detail.issueDate,
              totalCents: detail.totalCents,
            },
            detail.id,
          );
          return {
            data: {
              invoiceId: detail.id,
              invoiceNumber: detail.invoiceNumber,
              rule: '同销方 + 同开票日期 + 同价税合计',
              suspects: suspects.map((item) => ({
                id: item.id,
                invoiceNumber: item.invoiceNumber,
                issueDate: item.issueDate,
                totalYuan: item.totalCents === null ? null : formatCents(item.totalCents),
                url: `${config.appBaseUrl}/#/invoices/${item.id}`,
              })),
              explanation: suspects.length
                ? '存在同销方、同开票日期、同价税合计的其他发票，可能是同一张票的不同文件，也可能重复报销'
                : '未发现同销方 + 同日 + 同金额的疑似重复',
            },
            links: [
              invoiceLink(config, detail.id, detail.invoiceNumber),
              ...suspects.map((item) => invoiceLink(config, item.id, item.invoiceNumber)),
            ],
          };
        },
      },
      {
        name: 'suggest_project',
        description: '为待核对发票给出归类建议与依据（只读，不写入）',
        parameters: {
          type: 'object',
          properties: { invoiceId: { type: 'string' } },
          required: ['invoiceId'],
          additionalProperties: false,
        },
        execute: async (args) => {
          const invoiceId = asString(args, 'invoiceId', 64);
          if (!invoiceId) throw new Error('缺少 invoiceId');
          const detail = await getInvoiceDetail(db, workspaceId, invoiceId);
          if (!detail) throw new Error('发票不存在');
          const projects = await listProjects(db, workspaceId, { includeArchived: false });
          const haystack = [
            detail.sellerName ?? '',
            detail.remark ?? '',
            detail.buyerName ?? '',
            ...detail.items.map((item) => item.name ?? ''),
          ].join(' ');

          const suggestions = projects
            .map((project) => {
              const projectTokens = toTokens(`${project.name} ${project.code ?? ''} ${project.note ?? ''}`);
              const matched = projectTokens.filter((token) => haystack.includes(token));
              const score = matched.reduce((sum, token) => sum + token.length, 0);
              return {
                projectId: project.id,
                name: project.name,
                score,
                reasons: matched.length
                  ? matched.slice(0, 5).map((token) => `票面出现「${token}」`)
                  : [],
                url: `${config.appBaseUrl}/#/projects/${project.id}`,
              };
            })
            .filter((candidate) => candidate.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 3);

          return {
            data: {
              invoice: {
                id: detail.id,
                invoiceNumber: detail.invoiceNumber,
                sellerName: detail.sellerName,
                remark: detail.remark,
                projectId: detail.projectId,
                url: `${config.appBaseUrl}/#/invoices/${detail.id}`,
              },
              suggestions,
              note: suggestions.length
                ? '建议仅供参考，确认后才会写入归类'
                : '未找到与票面信息匹配的项目，可手动选择或先创建项目',
            },
            links: [
              invoiceLink(config, detail.id, detail.invoiceNumber),
              ...suggestions.map((suggestion) => projectLink(config, suggestion.projectId, suggestion.name)),
            ],
            suggestions,
          };
        },
      },
    ];
  }

  async #execute(name: string, args: Record<string, unknown>): Promise<AssistantToolResult> {
    const tool = this.#tools().find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`不支持的工具：${name}`);
    return tool.execute(args);
  }

  #projectSummaryText(data: Record<string, unknown>): string {
    return `项目「${data.name}」：已确认 ${data.invoiceCount} 张，票面 ¥${data.totalYuan}，已登记报销 ¥${data.registeredYuan}，待到账 ¥${data.pendingArrivalYuan}，实际到账 ¥${data.arrivedYuan}。`;
  }

  /** 无模型或模型不可用时的确定性回答 */
  async #fallback(message: string, warnings: string[]): Promise<AssistantReply> {
    const text = message.trim();
    const invoiceNumber = /(\d{8,20})/.exec(text)?.[1];
    const toolCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [];

    if (/待到账|未到账|待打款/.test(text)) {
      toolCalls.push({ name: 'pending_arrivals', arguments: {} });
      const result = await this.#execute('pending_arrivals', {});
      const data = result.data as Record<string, any>;
      return {
        answer: `当前待到账 ${data.count} 张，合计 ¥${data.pendingArrivalYuan}。${
          data.items.length
            ? `例如 ${data.items.slice(0, 3).map((item: any) => `${item.invoiceNumber ?? item.id.slice(0, 8)}（¥${item.reimbursedAmountYuan}）`).join('、')}。`
            : ''
        }`,
        links: result.links,
        mode: 'fallback',
        toolCalls,
        warnings,
      };
    }

    if (/重复|查重|同一张/.test(text) && invoiceNumber) {
      const search = await this.#execute('search_invoices', { q: invoiceNumber, pageSize: 5 });
      const first = (search.data.items as any[])[0];
      if (!first) {
        return {
          answer: `没有找到票号 ${invoiceNumber} 的发票。`,
          links: [],
          mode: 'fallback',
          toolCalls: [{ name: 'search_invoices', arguments: { q: invoiceNumber } }],
          warnings,
        };
      }
      toolCalls.push({ name: 'explain_duplicates', arguments: { invoiceId: first.id } });
      const result = await this.#execute('explain_duplicates', { invoiceId: first.id });
      const data = result.data as Record<string, any>;
      return {
        answer: `${data.explanation}。判定规则：${data.rule}。${
          data.suspects.length ? `疑似对象：${data.suspects.map((item: any) => item.invoiceNumber ?? item.id).join('、')}。` : ''
        }`,
        links: result.links,
        mode: 'fallback',
        toolCalls,
        warnings,
      };
    }

    if (/建议|归类|归入|放哪个项目/.test(text) && invoiceNumber) {
      const search = await this.#execute('search_invoices', { q: invoiceNumber, pageSize: 5 });
      const first = (search.data.items as any[])[0];
      if (!first) {
        return {
          answer: `没有找到票号 ${invoiceNumber} 的发票。`,
          links: [],
          mode: 'fallback',
          toolCalls: [{ name: 'search_invoices', arguments: { q: invoiceNumber } }],
          warnings,
        };
      }
      toolCalls.push({ name: 'suggest_project', arguments: { invoiceId: first.id } });
      const result = await this.#execute('suggest_project', { invoiceId: first.id });
      const data = result.data as Record<string, any>;
      const suggestions = (result.suggestions ?? []) as ProjectSuggestion[];
      const answer = suggestions.length
        ? `建议归入「${suggestions[0]!.name}」，依据：${suggestions[0]!.reasons.join('、') || '票面信息匹配'}。这仅是建议，需你在页面确认后才会写入。`
        : '未找到与票面信息匹配的项目，可手动选择或先创建项目。';
      return { answer, links: result.links, mode: 'fallback', toolCalls, suggestions, warnings };
    }

    if (/项目/.test(text)) {
      const projects = await listProjects(this.#db, this.#workspaceId, { includeArchived: false });
      const matched = projects.find((project) => text.includes(project.name));
      if (matched) {
        toolCalls.push({ name: 'project_summary', arguments: { projectId: matched.id } });
        const result = await this.#execute('project_summary', { projectId: matched.id });
        return {
          answer: this.#projectSummaryText(result.data),
          links: result.links,
          mode: 'fallback',
          toolCalls,
          warnings,
        };
      }
      toolCalls.push({ name: 'project_summary', arguments: {} });
      const result = await this.#execute('project_summary', {});
      const items = (result.data.items as any[]) ?? [];
      return {
        answer: items.length
          ? `共 ${items.length} 个项目：${items
              .slice(0, 5)
              .map((item) => `${item.name}（已确认 ${item.invoiceCount} 张，待到账 ¥${item.pendingArrivalYuan}）`)
              .join('；')}。`
          : '当前还没有项目。',
        links: result.links,
        mode: 'fallback',
        toolCalls,
        warnings,
      };
    }

    const dateRange = /(\d{4}-\d{2}-\d{2}).{0,6}?(\d{4}-\d{2}-\d{2})/.exec(text);
    const status = /待核对/.test(text)
      ? 'needs_review'
      : /已确认/.test(text)
        ? 'confirmed'
        : /识别失败/.test(text)
          ? 'failed'
          : undefined;
    const args: Record<string, unknown> = {
      q: invoiceNumber ?? (/^[\u4e00-\u9fa5A-Za-z0-9]{2,20}$/.test(text) ? text : undefined),
      recognitionStatus: status,
      issueDateFrom: dateRange?.[1],
      issueDateTo: dateRange?.[2],
      pageSize: 10,
    };
    toolCalls.push({ name: 'search_invoices', arguments: args });
    const result = await this.#execute('search_invoices', args);
    const data = result.data as Record<string, any>;
    return {
      answer: data.total
        ? `找到 ${data.total} 张发票，${data.items
            .slice(0, 5)
            .map((item: any) => `${item.invoiceNumber ?? item.id.slice(0, 8)}（${item.sellerName ?? '销方未知'}，¥${item.totalYuan ?? '—'}）`)
            .join('；')}${data.total > 5 ? ' 等' : ''}。`
        : '没有找到符合条件的发票。可以尝试项目名、票号、日期范围或「待到账」。',
      links: result.links,
      mode: 'fallback',
      toolCalls,
      warnings,
    };
  }

  async #callModel(messages: unknown[]): Promise<{
    content: string | null;
    toolCalls: Array<{ id: string; name: string; arguments: string }>;
  }> {
    const { baseUrl, model, apiKey, timeoutMs } = this.#config.assistant;
    const endpoint = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.2,
        max_tokens: 800,
        tool_choice: 'auto',
        tools: this.#tools().map((tool) => ({
          type: 'function',
          function: { name: tool.name, description: tool.description, parameters: tool.parameters },
        })),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`模型服务返回 HTTP ${response.status}`);
    const payload = (await response.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
        };
      }>;
    };
    const message = payload.choices?.[0]?.message;
    const toolCalls = (message?.tool_calls ?? []).map((call, index) => ({
      id: call.id ?? `call_${index}`,
      name: call.function?.name ?? '',
      arguments: call.function?.arguments ?? '{}',
    }));
    return { content: message?.content ?? null, toolCalls };
  }

  async #modelAnswer(
    message: string,
    warnings: string[],
  ): Promise<AssistantReply | null> {
    const tools = this.#tools();
    const messages: unknown[] = [
      {
        role: 'system',
        content:
          '你是「票夹」发票台账助手。只能依据工具返回的数据回答，金额必须使用工具返回的元金额字符串；不要编造发票、项目或链接；不要执行写入操作。回答用简洁中文；涉及归类时明确说明需要用户在页面确认。',
      },
      { role: 'user', content: message },
    ];
    const toolCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
    const links: AssistantLink[] = [];
    let suggestions: ProjectSuggestion[] | undefined;
    let finalText: string | null = null;

    for (let step = 0; step < this.#config.assistant.maxSteps; step += 1) {
      const completion = await this.#callModel(messages);
      if (completion.toolCalls.length === 0) {
        finalText = (completion.content ?? '').trim();
        break;
      }
      messages.push({
        role: 'assistant',
        content: completion.content ?? null,
        tool_calls: completion.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        })),
      });
      for (const call of completion.toolCalls) {
        if (!tools.some((tool) => tool.name === call.name)) {
          warnings.push(`模型请求了未知工具 ${call.name}，已忽略`);
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify({ error: 'unknown_tool' }),
          });
          continue;
        }
        let args: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(call.arguments || '{}');
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('arguments must be an object');
          }
          args = parsed as Record<string, unknown>;
        } catch {
          warnings.push(`工具 ${call.name} 参数不合法，已忽略`);
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify({ error: 'invalid_arguments' }),
          });
          continue;
        }
        try {
          const result = await this.#execute(call.name, args);
          toolCalls.push({ name: call.name, arguments: args });
          links.push(...result.links);
          if (result.suggestions) suggestions = result.suggestions;
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify({ data: result.data, suggestions: result.suggestions ?? [] }),
          });
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          warnings.push(`工具 ${call.name} 执行失败：${reason}`);
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify({ error: reason }),
          });
        }
      }
    }

    if (!finalText) return null;

    // 结构校验：限制长度，并剔除模型自行生成的 URL（链接只来自工具结果）
    let answer = finalText.slice(0, 4000);
    if (/https?:\/\//i.test(answer)) {
      answer = answer.replace(/https?:\/\/\S+/gi, '').replace(/\s{2,}/g, ' ').trim();
      warnings.push('模型回答中包含自行生成的链接，已移除；请使用下方系统链接');
    }
    if (!answer) return null;
    return {
      answer,
      links: [...new Map(links.map((link) => [`${link.type}:${link.id}`, link])).values()].slice(0, 20),
      mode: 'model',
      toolCalls,
      suggestions,
      warnings,
    };
  }

  async chat(message: string): Promise<AssistantReply> {
    const warnings: string[] = [];
    const trimmed = message.trim();
    if (!trimmed) throw new Error('请输入问题');
    if (trimmed.length > 500) throw new Error('问题过长（最多 500 字）');

    const { enabled, baseUrl, model } = this.#config.assistant;
    if (enabled && baseUrl && model) {
      try {
        const reply = await this.#modelAnswer(trimmed, warnings);
        if (reply) return reply;
        warnings.push('模型未给出可用回答，已切换到内置查询');
      } catch (error) {
        warnings.push(
          `模型不可用（${error instanceof Error ? error.message : String(error)}），已切换到内置查询`,
        );
        logger.warn('assistant model failed', {
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const fallback = await this.#fallback(trimmed, warnings);
    return fallback;
  }
}
