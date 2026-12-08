# 发票台账（Phase 1）实施计划

> 本计划由 Superpowers `writing-plans` 拆解，执行方式：本会话内联实现（用户已指定「开始实现第一阶段」）。

**Goal:** 用 SQLite 跑通「上传合成 PDF → 提取票号金额 → 人工确认 → 归入项目 → 查重 → 报销/到账 → 项目汇总」闭环，并为 PostgreSQL、OIDC、本地 OCR 预留结构。

**Architecture:** 单进程 Node 24 + TypeScript（原生类型擦除，无构建步骤），`node:http`/Express 5 提供 JSON API 与静态 SPA，`node:sqlite` 持久化，PDF 文字层用 pdfjs-dist 提取。文件与元数据分离：PDF 落到独立挂载目录，数据库只存引用 + SHA-256。

**Tech Stack:** Node 24、Express 5、multer 2、pdfjs-dist 5、node:sqlite、pdf-lib（仅生成合成票据）、node:test。

**Spec:** `docs/需求拆解.md`（本仓库内整理的用户需求）

## Global Constraints

- 中文界面与中文文档；金额一律整数分（cents），票号为字符串并保留前导零。
- 所有数据访问以 `workspace_id` 为隔离边界；每个请求在后端校验。
- 默认仅绑定 `127.0.0.1`；云端 AI 默认关闭。
- 时间统一 ISO-8601 UTC 字符串；ID 使用 UUID v4。
- 不引入 ORM；SQL 保持单一来源，PostgreSQL 仅做占位符与迁移方言适配。

## 文件结构

```
src/config.ts              环境变量与 .env 读取
src/db/index.ts            数据库接口（all/get/run/transaction）
src/db/sqlite.ts           node:sqlite 适配
src/db/migrate.ts          迁移执行器
migrations/sqlite/*.sql    SQLite 迁移
src/auth/*.ts              密码散列、会话、鉴权中间件
src/domain/money.ts        金额解析为分
src/domain/invoice-number.ts 票号规范化与 dedup_key
src/domain/dedupe.ts       精确/疑似查重
src/domain/invoices.ts     上传、识别、确认、编辑、查询
src/domain/projects.ts     项目 CRUD 与归档
src/domain/reimbursement.ts 报销状态机
src/domain/summary.ts      项目汇总
src/pdf/text.ts            PDF 文字层提取与行重建
src/pdf/fields.ts          票面字段解析
src/pdf/recognize.ts       识别编排（文字层 → 失败/待核对）
src/http/*.ts              路由、中间件、错误
public/*                   SPA
scripts/make-samples.mjs   合成票据生成
scripts/e2e.mjs            端到端脚本
tests/*.test.ts            单元与集成测试
```

## 数据模型（要点）

| 表 | 关键列 | 说明 |
| --- | --- | --- |
| `workspaces` | id, name | 数据隔离边界 |
| `users` | email, password_hash, oidc_issuer, oidc_subject | 身份；OIDC 以 issuer+subject 绑定 |
| `workspace_members` | workspace_id, user_id, role | 角色 admin/member |
| `sessions` | token_hash, user_id, workspace_id, expires_at | 服务端会话，可撤销 |
| `projects` | workspace_id, name, status | 归档后不可再归类 |
| `invoice_files` | sha256, storage_path, original_name, size_bytes, page_count | 唯一 `(workspace_id, sha256)` 防重复文件 |
| `invoices` | 票面字段、识别状态、报销状态、金额分 | `dedup_key` 唯一索引防并发重复入账 |
| `invoice_items` | 明细行 | 名称/规格/单位/数量/单价/税率/金额 |
| `invoice_events` | actor, action, detail_json | 操作人、时间、变更内容 |
| `recognition_runs` | source, status, error | 识别来源与失败原因 |

## 权限边界

- **部署管理员**：环境变量与识别服务/云端 AI 凭据，仅能由部署者配置，应用内不可改。
- **工作空间管理员**：成员增删改、角色调整；项目归档/删除；发票删除。
- **成员**：上传、校对确认、归类、报销/到账登记、导出，仅限所属工作空间。
- 所有列表/详情/原件/导出查询都带 `workspace_id`；跨空间访问统一返回 404。

## 任务拆解

- [ ] T1 配置与迁移：`config.ts`、`db/*`、`migrations/sqlite/0001_init.sql`，启动自动迁移。
- [ ] T2 鉴权：scrypt 密码、会话 Cookie、`requireAuth`/`requireAdmin`、首启动管理员种子。
- [ ] T3 PDF：文字层提取、行重建、票面字段解析（数电/增值税电子、红字负数）。
- [ ] T4 入库：多文件上传、SHA-256 去重、异步识别队列、状态流转、重试幂等。
- [ ] T5 查重：文件哈希唯一索引 + 确认时 `dedup_key` 唯一索引 + 疑似重复提示。
- [ ] T6 项目与报销：项目 CRUD/归档、批量归类、报销状态机、审计事件。
- [ ] T7 汇总与导出：项目汇总四类金额、筛选结果 CSV（UTF-8 BOM）。
- [ ] T8 前端：登录、收件箱、详情同屏校对、项目汇总、成员管理。
- [ ] T9 合成票据与测试：4 类 PDF 样本、单元/集成测试、e2e 脚本。
- [ ] T10 交付：Dockerfile、Compose、`.env.example`、中文部署文档、验收报告。

## Review Focus（最易出错的输入）

1. 20 位票号含前导零：必须以字符串原样保存，禁止转 Number。
2. 红字发票负数金额：汇总时符号必须保留，不得取绝对值。
3. 同一 PDF 改名后再传：必须命中 `(workspace_id, sha256)` 唯一索引。
4. 同票号不同文件并发确认：必须由唯一索引兜底，第二个请求返回 409 而不是双入账。
5. 跨工作空间猜 ID：必须 404，且不得泄露存在性。
