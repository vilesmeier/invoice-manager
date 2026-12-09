# 竖排购销方标签解析 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在保留现有横排票据解析的前提下，利用 PDF 文字片段坐标识别竖排「购买方 / 销售方」标签及左右双栏名称、税号。

**Architecture:** `extractPdfText` 额外返回带页面和坐标的文字片段；`parseInvoiceText` 接受可选片段，先尝试竖排双栏解析，失败时回退到现有按行解析。表格区域整体排除，缺失字段继续进入 `missing` 并让发票保持待核对。

**Tech Stack:** Node 24、TypeScript type stripping、pdfjs-dist、pdfkit 合成样票、node:test。

**Spec:** 用户 2026-12-09 任务一说明；真实样票仅本地验证，仓库只保留合成 PDF。

## Global Constraints

- 仓库、测试输出和日志不得包含真实票面数据。
- 关闭云端 OCR 验证文字层全链路。
- 横排票据解析、扫描件 OCR、票号查重、金额提取不得回归。
- 结果不确定时保留空值并进入待核对，不猜测栏位。

## File Structure

- `src/pdf/text.ts`：返回 `PdfTextFragment[]` 坐标片段。
- `src/pdf/fields.ts`：竖排标签检测、左右栏名称/税号关联、横排回退。
- `src/pdf/recognize.ts`：文字层解析传入片段。
- `samples/vertical-party-columns.pdf`：双方都有名称的合成样票。
- `samples/vertical-party-buyer-empty.pdf`：买方名称为空的合成样票。
- `tests/vertical-parties.test.ts`：解析单测与上传/待核对/重识别/确认全链路。

## Task 1: 建立合成样票与失败测试

- [x] 生成两张保留竖排标签、左右双栏版式的合成 PDF。
- [x] 写出双方识别、买方空值、税号不串栏、项目名称不误判的解析测试。
- [x] 写出关闭 OCR 的上传 → 待核对 → 重新识别 → 确认全链路测试。
- [x] 运行测试确认在实现前失败。

## Task 2: 暴露坐标片段并实现双栏解析

- [x] `PdfTextResult` 增加按页文字片段，保留 x/y/width/height。
- [x] 识别同一 x 列逐字向下的「购买方 / 销售方」标签。
- [x] 按标签中点划分左右栏，关联名称和税号。
- [x] 用表格头 y 坐标排除明细表区域。
- [x] 竖排解析成功时覆盖按行结果；未检测到竖排标签时保持原逻辑。
- [x] 文字层识别调用传入片段；OCR 路径保持两参数调用。

## Task 3: 回归与提交

- [x] `npm run typecheck`
- [x] `node --test tests/vertical-parties.test.ts`
- [x] `node --test tests/unit.test.ts`
- [x] `npm run test:isolated`（89/89）
- [x] `npm run test:e2e`（78/78）
- [x] 本地用真实样票验证（不写入仓库/日志）
- [x] 只提交本任务文件，保留上一轮未提交的登录改动
