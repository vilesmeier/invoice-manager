# 第三阶段实施计划：3A 邮箱导入 → 3B MCP → 3C 内置助手

> Superpowers `writing-plans` 拆解；沿用第二阶段的 TypeScript/Express、SQLite/PostgreSQL、OIDC 与工作空间隔离。

**Goal:** 让票据能自动进入台账（IMAP），让外部 Agent 能只读查询（MCP），并在页面内提供受权限约束的 AI 助手。

**Architecture:** 邮箱同步为进程内调度器 + `imapflow` 只读拉取 + `mailparser` 解析附件，复用 `ingestPdf` 上传管线；
MCP 为独立 stdio 进程，通过 Bearer Token 调主应用的只读 `/api/mcp/*`；助手与 MCP 共用 `src/query/*` 业务查询，模型调用可选（OpenAI 兼容），默认关闭。

## 任务

- [x] T1 迁移 0003（SQLite + PostgreSQL）：发票来源字段、邮件账号/同步进度/邮件/附件、API Token。
- [x] T2 抽取共享入库管线 `ingestPdf`，上传路由改为复用；发票 DTO 暴露来源。
- [x] T3 IMAP 客户端与同步服务：只读、UIDVALIDITY/UID、起点策略、进度持久化、附件失败可重试。
- [x] T4 邮件设置与导入记录 API + 设置页（测试连接、立即同步、暂停、重试）。
- [x] T5 3A 专项测试：测试 IMAP 服务器，重复同步、转发重复、部分失败、重启续跑、跨空间。
- [x] T6 Bearer Token（只读、过期、撤销）与 `/api/mcp/*` 只读接口。
- [x] T7 `mcp-server/` stdio 桥接（五个只读工具），MCP 客户端测试（发现/调用/分页/拒绝/撤销）。
- [x] T8 助手查询工具与服务端编排：模型可选、结构化校验、链接服务端生成、无模型降级。
- [x] T9 助手页面与归类建议确认流程（沿用现有归类写入与审计）。
- [x] T10 3C 测试：本地假模型服务、工具循环、越权与模型不可用降级。
- [x] T11 回归（SQLite/PostgreSQL/OIDC/OCR/备份）、浏览器验收、文档与验收报告。

## 关键设计

1. **邮箱只读**：`getMailboxLock(folder, { readOnly: true })` + 只读 FETCH，永不写 `\Seen`；只保存 UID/UIDVALIDITY/Message-ID/主题/发件人/日期。
2. **幂等**：`mail_messages(account_id, folder, uidvalidity, uid)` 唯一 + `mail_attachments(message_id, part_id)` 唯一 + 既有 `invoice_files(workspace_id, sha256)` 唯一。
3. **起点**：`now`（默认，记录当前 UID 上界）、`days`（按天数回看）、`all`；UIDVALIDITY 变化时按策略重置。
4. **MCP 鉴权**：Token 只存 SHA-256，绑定 workspace + `read` scope，可过期/撤销；每次请求在服务端解析并校验，跨空间返回 404。
5. **助手边界**：金额与链接全部由服务端工具结果生成；模型只负责选择工具与组织语言；工具参数经校验；模型不可用走确定性解析。
6. **归类建议**：只返回建议与依据，不写入；用户确认后调用现有 `assignProject`，保留审计。
