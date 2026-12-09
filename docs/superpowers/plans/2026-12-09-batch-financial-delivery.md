# 报销批次财务交付包 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为已登记的报销批次增加 XLSX 报销单、原件 ZIP 和组合交付包，继续保留 CSV；所有导出复用工作空间鉴权与同一批次快照。

**Architecture:** 新增无依赖的最小 ZIP/OOXML 写出器；批次交付领域模块一次读取批次和原件元数据，生成快照，再由快照生成 XLSX、原件 ZIP 或组合 ZIP。路由只做鉴权、状态校验和下载响应；前端增加导出入口。

**Tech Stack:** Node 24、TypeScript、Express 5、node:zlib、node:test、SQLite/PostgreSQL。

**Spec:** 用户 2026-12-09 任务二说明；分次到账和待处理工作台不在本次范围。

## Global Constraints

- 只允许已登记批次导出；草稿返回 400。
- 所有查询按 `workspace_id` 隔离，跨工作空间返回 404。
- XLSX 与 ZIP 必须来自同一份批次快照。
- 票号按文本写入，保留前导零与完整位数。
- 原件按批次明细顺序编号；缺失原件在 XLSX 和说明文件中明确列出。
- 继续保留现有 CSV 下载。
- 不新增运行时依赖。

## File Structure

- `src/export/zip.ts`：无依赖 ZIP 写出器（含 CRC32、UTF-8 文件名）。
- `src/export/xlsx.ts`：最小 OOXML XLSX 写出器。
- `src/domain/reimbursement-batch-delivery.ts`：批次/原件快照、XLSX、原件 ZIP、组合包。
- `src/http/download.ts`：下载响应头与二进制发送。
- `src/http/routes/reimbursement-batches.ts`：三个导出路由。
- `src/http/app.ts`：注入 config。
- `public/js/api.js` / `public/js/views/batch.js`：导出入口。
- `tests/reimbursement-batch-export.test.ts`：三张合成票、金额/原件对应、缺失、越权、草稿。
- `docs/财务交付包.md`：使用说明。

## Task 1: 失败测试

- [x] 建立三张合成票的已登记批次和独立存储目录。
- [x] 验证组合包中 XLSX 汇总/逐票、原件顺序、说明文件。
- [x] 验证前导零票号按文本写入。
- [x] 验证缺失原件在 XLSX 与说明中列出。
- [x] 验证跨工作空间 404、草稿 400。
- [x] 先运行确认导出路由 404。

## Task 2: ZIP 与 XLSX 写出器

- [x] 实现 CRC32、本地/中央目录、EOCD、UTF-8 文件名。
- [x] 实现 OOXML 内容类型、workbook、rels、styles、两个 sheet。
- [x] 票号使用 inline string；金额使用数值单元格。
- [x] 在测试中回读 ZIP 并检查 XLSX XML。

## Task 3: 快照与路由

- [x] 一次读取批次、逐票金额和 `invoice_files` 元数据。
- [x] 校验存储路径位于存储根目录，记录缺失原件。
- [x] 生成 XLSX、原件 ZIP、组合 ZIP。
- [x] 增加 `export`、`export.xlsx`、`originals.zip` 路由。
- [x] 路由要求已登记、按工作空间鉴权。
- [x] 组合包内 XLSX 与原件使用同一快照。

## Task 4: UI 与文档

- [x] 批次详情增加组合包、XLSX、原件 ZIP、CSV 入口。
- [x] 新增财务交付包使用说明。
- [ ] 用 dsh-browser 验收导出入口（当前浏览器 guest 被隔离，未能执行；已通过 API、静态资源和导出文件检查替代）。
- [x] `npm run typecheck`
- [x] `npm run test:isolated`（含 PostgreSQL，93/93）
- [x] `npm run test:e2e`（78/78）
