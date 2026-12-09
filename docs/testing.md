# 测试指南

票夹不引入额外的测试框架：后端使用 Node 内置的 `node:test`，端到端脚本直接启动应用并访问真实 HTTP 接口。
本文说明如何在本地与 Linux 容器中运行这些测试。

## 命令一览

| 命令 | 作用 |
| --- | --- |
| `npm run typecheck` | TypeScript 类型检查（`tsc --noEmit`） |
| `npm run test:isolated` | 全部测试文件，独立进程 + 串行（Linux / 容器推荐） |
| `npm test` | 同进程模式，历史入口；容器里可能停顿 |
| `npm run test:e2e` | SQLite 全链路验收，使用临时数据目录 |
| `npm run verify-backup` | SQLite 备份 → 恢复 → 校验记录与原件 |
| `npm run test:pg` | 仅 PostgreSQL 集成测试，需要可用的 PostgreSQL |
| `npm run verify-backup:pg` | PostgreSQL 备份恢复验收 |
| `npm run dev:imap` | 本地演示 IMAP 服务器（`testuser` / `testpass`，端口 1143） |

只跑单个测试文件：

```bash
node --test tests/unit.test.ts
```

## 进程隔离与代理

Linux 容器中推荐：

```bash
NO_PROXY=127.0.0.1,localhost,::1 \
no_proxy=127.0.0.1,localhost,::1 \
npm run test:isolated
```

`test:isolated` 使用 `--test-isolation=process --test-concurrency=1`，每个测试文件在独立子进程中
串行执行，不共享进程状态。如果环境设置了 `HTTP_PROXY` / `HTTPS_PROXY`，必须让回环地址绕过代理，
否则本地测试服务会被转发到代理。代理仍拦截回环请求时，可以再关闭 Node 24 的 fetch 代理开关：

```bash
NODE_USE_ENV_PROXY=0 npm run test:isolated
```

## PostgreSQL 测试

PostgreSQL 测试会重建目标库的 `public` schema，**只能指向专用测试库**，不要使用业务库：

```bash
PG_TEST_ADMIN_URL=postgres://postgres@127.0.0.1:55432/postgres \
PG_TEST_DATABASE=invoice_test_runner \
npm run test:isolated      # 也可以只跑 npm run test:pg
```

`npm run pg:serve` 依赖 Windows 专用的可选依赖 `@embedded-postgres/windows-x64`；Linux 请使用
Docker 或外部 PostgreSQL，并通过 `PG_TEST_ADMIN_URL` 提供连接：

```bash
docker compose -f docker-compose.postgres.yml up -d postgres
```

真实 PostgreSQL 的部署方式见[部署指南 §10](部署.md#10-postgresql-部署)。

## 测试覆盖

| 测试文件 | 覆盖内容 |
| --- | --- |
| `unit.test.ts` | 金额、票号、日期、查重键、状态机等纯函数 |
| `api.test.ts` | 上传、识别、核对、归类、查询、导出与权限 |
| `postgres.test.ts` | PostgreSQL 迁移、并发确认、事务与查询一致性 |
| `migration.test.ts` | SQLite → PostgreSQL 迁移与校验 |
| `oidc.test.ts` | 授权码 + PKCE、state/nonce、绑定与自动注册 |
| `ocr.test.ts` | OCR 触发、字段来源、失败与重试 |
| `mail.test.ts` | 只读同步、幂等、失败重试、跨空间隔离 |
| `mcp.test.ts` | 工具发现、分页、凭据过期/撤销与越权 |
| `assistant.test.ts` | 降级、工具循环、链接清理与只读建议 |
| `reimbursement-batch*.test.ts` | 批次创建/登记、分次到账、更正撤销与交付包 |

端到端脚本 `scripts/e2e.mjs` 使用临时数据目录启动应用，覆盖「上传 → 识别 → 确认 → 报销 → 导出」
的完整链路；`scripts/verify-backup.mjs` 在恢复后的数据上重新启动应用并比对原件 SHA-256。

## 当前版本实测（v0.4.1）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm run test:isolated` | 99 / 99（SQLite + PostgreSQL） |
| `npm run test:e2e` | 78 / 78 |
| `npm run test:pg` | 9 / 9 |
| 批次到账 / 交付包 / 迁移专项 | 4 / 4、4 / 4、2 / 2 |

## 验收记录

每次阶段的实测结果记录在：

- [版本与验证状态](releases/index.md)（已实测、待联调、计划）
- [验收报告](验收报告.md)（v0.2.0 / v0.3.0：PostgreSQL / OIDC / OCR）
- [批次到账验收记录](验收记录-批次到账.md)（v0.4.1：批次分次到账与部分核销）
- [v0.4.1 发布说明](releases/v0.4.1.md) 与 [v0.3.0 发布说明](releases/v0.3.0.md)

测试数字随版本变化，以实际命令输出为准。

## 注意

- 测试会启动并访问 `127.0.0.1` 上的临时 HTTP / OCR / IMAP 服务，需要本机端口可用。
- PostgreSQL 测试会清空目标库 schema，务必使用专用测试库。
- 端到端测试会创建临时目录并在结束后清理，不会污染 `DATA_DIR`。
