# 批次到账与分次核销 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让已登记报销批次支持多次到账登记、逐票金额分配、部分到账状态、更正/撤销留痕，并让单票、批次、项目与 XLSX 使用同一到账口径。

**Architecture:** 新增批次到账记录与逐票分配两张表；一次到账在单个事务中锁批次、校验未到账金额、插入记录/分配并更新发票聚合字段。批次 DTO 附带到账历史和分配明细；项目汇总和 XLSX 继续读取发票/批次同一金额字段。

**Tech Stack:** Node 24、TypeScript、Express 5、SQLite/PostgreSQL、现有 ZIP/XLSX 写出器、node:test。

**Spec:** 用户 2026-12-09「批次到账与分次核销」说明。

## Global Constraints

- 全部金额使用整数分；分配合计必须等于本次到账金额。
- 只允许已登记批次登记到账；到账总额不得超过批次未到账金额。
- 更正/撤销不得删除历史；必须保留原记录、操作人、时间、原因。
- 所有查询按 workspace_id 隔离；跨工作空间返回 404。
- 历史单票 `arrived_amount_cents` 必须原样保留且只计一次。
- 继续复用现有批次、单票报销、项目汇总和 XLSX 交付包。
- 分次到账与待处理工作台不新开独立页面；本次只做批次到账。

## File Structure

- `migrations/sqlite/0005_batch_arrivals.sql` / `migrations/postgres/0005_batch_arrivals.sql`
- `src/domain/reimbursement-batches.ts`：批次 DTO、汇总口径、到账服务。
- `src/domain/summary.ts`：项目/空间汇总改为已到账金额口径。
- `src/domain/invoices.ts`：部分到账标签。
- `src/http/routes/reimbursement-batches.ts`：到账登记/更正/撤销路由。
- `src/domain/reimbursement-batch-delivery.ts`：XLSX 到账金额/标签。
- `public/js/api.js`、`public/js/views/batch.js`：登记到账、历史、更正/撤销。
- `tests/reimbursement-batch-arrivals.test.ts`：三张合成票验收、重复、并发、更正、越权。
- `tests/migration.test.ts`：0004→0005 历史到账保留。
- `README.md`、`docs/验收记录-v0.5.0.md`：实际测试与结果。

## Task 1: 失败验收测试

- [x] 三张合计 300 元的合成票登记批次。
- [x] 第一笔 120 元分配后剩余 180 元。
- [x] 第二笔 180 元分配后整批结清。
- [x] 重复 idempotency key 不重复计数。
- [x] 并发登记不超出未到账金额。
- [x] 更正/撤销保留历史、操作人、时间、原因。
- [x] 跨工作空间 404。
- [x] 批次/项目/XLSX 金额一致。

## Task 2: 迁移与金额口径

- [x] 新增到账记录、逐票分配表及索引。
- [x] SQLite 0004→0005 保留历史单票到账金额。
- [x] 批次/项目汇总统一为 registered - arrived。
- [x] 部分到账标签；结清状态 received。
- [x] 历史单票到账只计一次。

## Task 3: 到账事务

- [x] 校验批次、日期、金额、流水号、分配和未到账余额。
- [x] 事务插入到账记录和分配，更新发票聚合/状态。
- [x] idempotency key 唯一；重复提交 409。
- [x] 并发覆盖检查；更正/撤销事务留痕。
- [x] 记录批次事件。

## Task 4: API、UI、导出一致性

- [x] 批次 DTO 增加到账历史和分配明细。
- [x] 到账登记/更正/撤销 API。
- [x] 批次详情展示已到账、剩余待到账、逐笔历史。
- [x] 登记到账对话框支持多票分配与合计校验。
- [x] 更正/撤销入口与原因。
- [x] XLSX 使用相同金额与部分到账标签。
- [x] README/验收记录更新。

## Task 5: 验证

- [x] `npm run typecheck`（通过）
- [x] 到账测试（4/4）
- [x] `npm run test:isolated`（SQLite + PostgreSQL，99/99）
- [x] `npm run test:e2e`（78/78）
- [x] XLSX 实际读取/导出验证（XML + ZIP）
- [ ] 浏览器点击验收（dsh-browser guest 被隔离，未执行）
- [x] 提交并推送（c367cfe）
