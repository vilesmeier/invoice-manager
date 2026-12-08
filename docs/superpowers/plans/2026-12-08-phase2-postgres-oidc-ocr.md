# 第二阶段实施计划：PostgreSQL → OIDC → 本地 OCR

> Superpowers `writing-plans` 拆解，执行方式：本会话内联实现，按依赖顺序推进，每项完成后运行相关测试。

**Goal:** 在现有 TypeScript/Express 架构上接入 PostgreSQL、标准 OIDC 登录与可独立部署的本地 OCR，保持 SQLite 默认部署与第一阶段全部业务规则不变。

**Architecture:** 沿用 `src/db` 的异步 `Database` 接口，新增 PostgreSQL 适配器与方言迁移；OIDC 以 `openid-client`（RP）+ 测试用 `oidc-provider`（OP）；OCR 为独立 Node 服务（pdfjs + @napi-rs/canvas 渲染 + tesseract.js 中文），主应用通过 `OCR_SERVICE_URL` 调用。

**Tech Stack:** Node 24、Express 5、node:sqlite、pg、openid-client 6、oidc-provider 9、tesseract.js 7、@napi-rs/canvas、pdfjs-dist、@embedded-postgres/windows-x64（本机真实 PostgreSQL 测试）。

## Global Constraints

- SQLite 仍是默认模式；`DATABASE_DRIVER=postgres` + `DATABASE_URL` 才启用 PG。
- 业务规则、页面与权限边界不变；金额整数分、票号字符串、跨工作空间 404。
- 云端视觉模型保持关闭；OCR 仅本地服务。
- OIDC 登录本身不授予工作空间权限；已有账号绑定必须显式确认。
- 每项完成即跑测试；最终跑 typecheck / test / e2e / verify-backup / 新增集成测试。

## 任务

- [x] T1 PostgreSQL 适配器：`src/db/postgres.ts`（Pool、`?`→`$n`、事务、unique 判定）、`open.ts` 按驱动选择、`migrations/postgres/0001_init.sql`。
- [x] T2 PG 一致性：COUNT/SUM 数值化、搜索大小写一致（`lower()`）、唯一约束并发确认、金额/前导零/日期。
- [x] T3 本机真实 PG：`scripts/lib/pg-local.mjs`（initdb + 启动 + 建库），`tests/postgres.test.ts`。
- [x] T4 SQLite→PG 数据迁移：`scripts/migrate-sqlite-to-pg.mjs`（保留 ID、成员关系、事件、原件引用；核对记录数与文件 SHA-256；不动源库）。
- [x] T5 PG 备份恢复：`scripts/backup-pg.mjs` / `restore-pg.mjs` + 验证脚本；Compose 与外部库文档。
- [x] T6 OIDC：`src/auth/oidc.ts`、路由 start/callback/logout、state/nonce/PKCE、issuer+subject 绑定、待确认绑定表、首个管理员引导。
- [x] T7 OIDC 测试：本地测试 OP（`oidc-provider`）覆盖成功/退出/无效 state/重放 code/同邮箱不同身份/角色权限。
- [x] T8 OCR 服务：`ocr-service/`（HTTP、PDF→图像、tesseract.js chi_sim、超时与错误码）、Dockerfile、Compose 片段。
- [x] T9 主应用 OCR 接入：文字层优先、缺字段回退 OCR、逐字段来源、冲突待核对、失败可重试、超时不悬挂。
- [x] T10 扫描件样本：真实图像型 PDF（渲染后嵌入），用于 OCR 与查重测试。
- [x] T11 交付：README、.env.example、部署文档、验收报告；SQLite 回归 + 浏览器验收。

## 关键设计决定

1. **PG 列类型**：`*_cents` 用 `INTEGER`（单票上限 21M 元），`SUM()` 返回 int8 字符串，代码中统一 `Number()`；ID/日期/票号保持 `TEXT`。
2. **SQL 单源**：运行期 SQL 继续用 `?`，PG 适配器改写为 `$n`；迁移按方言分目录。
3. **OIDC 身份**：`users` 增加 `oidc_issuer`/`oidc_subject`（已有）；邮箱冲突时写入 `oidc_pending_bindings`，由管理员确认，绝不按邮箱自动合并。
4. **首个管理员**：数据库无任何用户且 `AUTH_MODE=oidc` 时，首个成功登录者成为部署管理员；其余 OIDC 用户登录后默认无工作空间成员资格，需管理员添加。
5. **OCR 触发**：文字层字符不足，或缺少票号/开票日期/价税合计任一关键字段时调用；OCR 结果只填补/对照，人工确认值优先；OCR 不可用进入 `failed`（可重试/手工录入），不允许停在 `recognizing`。
