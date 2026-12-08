#!/usr/bin/env node
/**
 * 票夹 MCP Server（stdio 桥接）。
 *
 * 由 MCP 客户端启动，通过 Bearer Token 调用票夹只读接口：
 *   INVOICE_MCP_URL   应用地址，默认 http://127.0.0.1:8080
 *   INVOICE_MCP_TOKEN 在「设置 → MCP 凭据」创建的只读凭据
 *
 * 客户端配置示例（Claude Desktop / 其他 MCP 客户端）：
 * {
 *   "mcpServers": {
 *     "invoice-ledger": {
 *       "command": "node",
 *       "args": ["/absolute/path/to/mcp-server/server.mjs"],
 *       "env": { "INVOICE_MCP_URL": "http://127.0.0.1:8080", "INVOICE_MCP_TOKEN": "inv_..." }
 *     }
 *   }
 * }
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const VERSION = '0.3.0';

function createClient({ baseUrl, token }) {
  const root = baseUrl.replace(/\/$/, '');
  return async function call(path, query) {
    const url = new URL(`${root}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, String(value));
    }
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = { raw: text };
    }
    if (!response.ok) {
      const message = payload?.error?.message ?? `HTTP ${response.status}`;
      throw new Error(`票夹接口错误：${message}`);
    }
    return payload;
  };
}

export function createMcpServer({ baseUrl, token }) {
  const call = createClient({ baseUrl, token });
  const server = new McpServer({ name: 'invoice-ledger', version: VERSION });

  const respond = (result) => ({
    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    structuredContent: result,
  });

  server.registerTool(
    'search_invoices',
    {
      title: '搜索发票',
      description:
        '按关键词、项目、识别状态、报销状态与开票日期范围搜索发票，支持分页。返回结构化列表与可在票夹打开的链接。',
      inputSchema: {
        q: z.string().optional().describe('关键词：票号、销方、购方或备注'),
        projectId: z.string().optional().describe('项目 ID'),
        recognitionStatus: z
          .string()
          .optional()
          .describe('识别状态，逗号分隔：pending,recognizing,needs_review,confirmed,failed'),
        reimbursementStatus: z
          .string()
          .optional()
          .describe('报销状态，逗号分隔：unreimbursed,reimbursed,received'),
        issueDateFrom: z.string().optional().describe('开票日期起（YYYY-MM-DD）'),
        issueDateTo: z.string().optional().describe('开票日期止（YYYY-MM-DD）'),
        page: z.number().int().min(1).optional().describe('页码，默认 1'),
        pageSize: z.number().int().min(1).max(100).optional().describe('每页条数，默认 20'),
      },
    },
    async (args) => respond(await call('/api/mcp/invoices', args)),
  );

  server.registerTool(
    'get_invoice',
    {
      title: '发票详情',
      description: '按发票 ID 返回票面字段、明细行、报销与到账状态，以及可在票夹打开的链接。',
      inputSchema: { invoiceId: z.string().describe('发票 ID') },
    },
    async ({ invoiceId }) => respond(await call(`/api/mcp/invoices/${encodeURIComponent(invoiceId)}`)),
  );

  server.registerTool(
    'find_duplicates',
    {
      title: '疑似重复',
      description: '检查某张发票是否与同销方、同开票日期、同价税合计的其他发票疑似重复，并给出解释。',
      inputSchema: { invoiceId: z.string().describe('发票 ID') },
    },
    async ({ invoiceId }) =>
      respond(await call(`/api/mcp/invoices/${encodeURIComponent(invoiceId)}/duplicates`)),
  );

  server.registerTool(
    'project_summary',
    {
      title: '项目汇总',
      description: '返回项目已确认发票张数、票面合计、已登记报销、待到账与实际到账金额。',
      inputSchema: { projectId: z.string().describe('项目 ID') },
    },
    async ({ projectId }) =>
      respond(await call(`/api/mcp/projects/${encodeURIComponent(projectId)}/summary`)),
  );

  server.registerTool(
    'pending_arrivals',
    {
      title: '待到账查询',
      description: '列出已登记报销但尚未到账的发票，并汇总待到账金额；可按项目过滤。',
      inputSchema: {
        projectId: z.string().optional().describe('项目 ID（可选）'),
      },
    },
    async (args) => respond(await call('/api/mcp/pending-arrivals', args)),
  );

  return server;
}

async function main() {
  const baseUrl = process.env.INVOICE_MCP_URL ?? 'http://127.0.0.1:8080';
  const token = process.env.INVOICE_MCP_TOKEN ?? '';
  if (!token) {
    console.error('缺少 INVOICE_MCP_TOKEN，请在票夹「设置 → MCP 凭据」创建只读凭据');
    process.exit(1);
  }
  const server = createMcpServer({ baseUrl, token });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`invoice-ledger MCP server 已启动（${baseUrl}）`);
}

import { pathToFileURL } from 'node:url';
const isMain = process.argv[1]
  ? pathToFileURL(process.argv[1]).href === import.meta.url
  : false;
if (isMain) await main();
