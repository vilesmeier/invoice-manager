# 参与开发

本文面向修改代码或文档的贡献者：如何启动开发环境、项目结构、迁移约定，以及如何构建文档站。

## 环境

- Node.js ≥ 24（使用原生 TypeScript 类型擦除与 `node:sqlite`，没有构建步骤）；
- npm（随 Node 提供）；
- 可选：Docker（PostgreSQL 测试或容器验收）、Python 3.10+（构建文档站）。

```bash
npm install
cp .env.example .env
# 建议改为开发专用数据目录，避免与验收实例共用
# DATA_DIR=./data/dev
# SQLITE_PATH=./data/dev/invoice.db
# INVOICE_STORAGE_DIR=./data/dev/files
# APP_PORT=18080
npm run dev          # node --watch src/server.ts
```

启动后访问 <http://127.0.0.1:18080>。管理员账号由 `ADMIN_EMAIL` / `ADMIN_PASSWORD` 在首次启动时创建。

## 目录结构

```text
src/
  config.ts            环境变量与 .env 读取、启动校验
  db/                  Database 接口、SQLite / PostgreSQL 适配、迁移执行器
  auth/                scrypt 密码、会话、Cookie、OIDC
  domain/              金额、票号、查重、发票、项目、报销、批次、汇总
  pdf/                 文字层提取、票面字段解析、识别队列（含 OCR 回退）
  ocr/                 DeepSeek OCR API 客户端与版面 token 解析
  mail/                IMAP 只读同步
  assistant/           内置助手与工具循环
  export/              CSV / XLSX / 原件 ZIP 与财务交付包
  http/                路由、鉴权中间件、错误处理
public/                中文 SPA（原生 ESM，无构建步骤）
migrations/sqlite/     SQLite 迁移（保留历史）
migrations/postgres/   PostgreSQL 迁移
mcp-server/            stdio MCP 桥接（独立小包）
tests/                 单元、接口、PostgreSQL、OIDC、OCR、邮箱、MCP、批次测试
scripts/               e2e、备份恢复、PG 迁移、样本生成
docs/                  MkDocs 文档源
mkdocs.yml             文档站配置
requirements-docs.txt  文档站构建依赖
```

## 代码约定

- **金额用整数分**：数据库列以 `_cents` 结尾，API 与前端也传整数分，格式化只在展示层做。
- **票号是字符串**：保留前导零与完整 20 位，禁止转数字。
- **工作空间是隔离边界**：每个领域函数都接收 `workspaceId`，所有 SQL 都带 `workspace_id`；
  查不到统一返回 `404`。
- **识别状态与报销状态分开**：两条状态机互不影响。
- **数据库中立**：业务 SQL 使用 `?` 占位符，由适配层改写成 `$n`；不要写方言专属语法。
- **变更留痕**：金额、状态与归属的修改写入操作记录，不静默覆盖。

更多设计说明见[数据模型与权限边界](数据模型与权限边界.md)。

## 数据库迁移

迁移在应用启动时自动执行，每个迁移在独立事务中执行并记录 SHA-256。

1. 在 `migrations/sqlite/` 与 `migrations/postgres/` **同时**新增同名序号的迁移；
2. 不要修改已经发布的迁移文件——校验和不一致会导致启动被拒绝；
3. 新增迁移要同时兼容 SQLite 与 PostgreSQL 的类型与约束差异；
4. 在测试中覆盖两种驱动，至少跑 `npm run test:isolated` 与 `npm run test:pg`。

## 测试

```bash
npm run typecheck
npm run test:isolated
npm run test:e2e
```

Linux 容器与代理环境的注意事项见[测试指南](testing.md)。

## 文档站

文档使用 [MkDocs Material](https://squidfunk.github.io/mkdocs-material/) 构建，源文件在 `docs/`：

```bash
python -m venv .venv
. .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements-docs.txt
mkdocs serve                  # http://127.0.0.1:8000/invoice-manager/，热重载
mkdocs build --strict         # 与 CI 相同的检查
```

目录约定：

```text
docs/
  index.md                   首页
  quickstart.md              快速开始
  guide/                     用户指南（上传、识别、核对、查重、项目、报销、批次）
  guide/integrations/        集成总览；OIDC/OCR/MCP/助手在各页
  guide/ocr.md 等            集成详情
  deploy/ghcr.md             GHCR 镜像部署
  部署.md / configuration.md 部署与配置的唯一维护入口
  troubleshooting.md         故障排查
  releases/                  版本与验证状态、发布说明
  验收报告.md 等             历史验收记录
  assets/screenshots/        历史验收截图（合成数据）
  assets/ui-redesign/        v0.4.2 财务工作台截图（合成数据）
```

- 新增页面后要在 `mkdocs.yml` 的 `nav` 中登记，否则 `--strict` 会因未在导航中的文件而失败；
- `docs/superpowers/` 是开发过程记录，已在 `exclude_docs` 中排除，不会进入站点；
- 当前界面截图放在 `docs/assets/ui-redesign/`；历史验收截图保留在 `docs/assets/screenshots/`。使用相对路径，替代文字要说明画面内容；
- 中文标题生成锚点时使用了 `pymdownx.slugs`，`#4-环境变量` 这类链接可直接使用；
- 搜索使用 `search` 插件（中文 + 英文），本地可用「部分到账」「MCP」等关键词验证：
  启动 `mkdocs serve` 后在搜索框输入「部分到账」，应能定位到批次页。

PR 指向 `master` 时，[`mkdocs-pages.yml`](https://github.com/vilesmeier/invoice-manager/blob/master/.github/workflows/mkdocs-pages.yml)
只执行 strict 构建；推送到 `master` 后，构建成功再部署到 GitHub Pages。手动 `workflow_dispatch`
也只在 `master` 上部署。该工作流只在 GitHub（`github.server_url == 'https://github.com'`）上执行，
Gitea 侧会跳过。首次启用需要在仓库 Settings → Pages 把 Source 设为 **GitHub Actions**，不使用 `gh-pages` 分支。

应用镜像走另一条链路：Gitea 的镜像工作流只同步分支/tag 到 GitHub，应用 Release 在 GitHub 手动创建；
Release 发布后触发 `.github/workflows/docker-publish.yml` 构建 GHCR 镜像。文档发布与应用镜像发布互不影响。

## 提交与发布

- 提交信息使用 `feat:` / `fix:` / `docs:` / `chore:` / `ci:` 前缀，说明改了什么而不是怎么改；
- 发布镜像由 GitHub Release 触发，见 `.github/workflows/docker-publish.yml`；
- 版本号同时出现在 `package.json`、`APP_VERSION` 与发布说明中，发版时保持一致。
