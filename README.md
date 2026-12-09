# 票夹 · 发票管理与报销台账

面向个人与小团队的中文、自托管发票台账。优先支持中国数电发票与增值税电子发票 PDF，
把「上传 → 识别 → 核对 → 归类 → 查重 → 报销 → 到账 → 汇总 → 导出」做成一条闭环。

当前版本：**第三阶段（v0.3.0）**——在 PostgreSQL / OIDC / DeepSeek OCR API 之上，新增邮箱自动导入、只读 MCP Server 与内置台账助手；
SQLite 仍是默认模式，应用默认只监听 `127.0.0.1`。

![台账](screenshots/02-inbox.png)

## 已实现

### 发票台账（第一阶段）

- **工作空间与权限**：工作空间为数据隔离边界，管理员 / 成员两种角色；成员管理、密码重置、会话撤销。
- **发票入库**：拖拽 / 批量上传 PDF，SHA-256 去重，页数与大小限制，异步识别（待处理 → 识别中 → 待核对 / 识别失败 → 已确认），失败可重试或手工录入。
- **票面识别**：读取 PDF 文字层，提取票种、发票代码 / 号码、开票日期、购销双方名称与税号、不含税金额、税额、价税合计、明细行、备注、开票人；票号按字符串保存并保留前导零；红字负数金额保留符号；金额一律整数分。
- **人工核对**：原件与字段同屏，逐字段标注识别来源，展示冲突与缺失项。
- **查重**：同一工作空间跨项目；上传按文件 SHA-256 拦截相同 PDF；确认时按 20 位票号或「发票代码 + 号码」精确查重，数据库唯一索引兜底并发；同销方 + 同日期 + 同金额给出疑似重复提示。
- **项目与报销**：项目创建 / 编辑 / 归档、批量归类；识别状态与报销状态分开；登记报销与到账、纠正金额与日期并记录操作人；项目汇总四类金额；按筛选导出 CSV。
- **报销批次与分次到账**：从同一项目勾选多张「已确认、未报销」发票建立草稿，逐票核对/调整金额后一次登记；登记后可按笔登记到账、分配到一张或多张发票，未结清时显示「部分到账」，结清后为「已到账」；支持更正/撤销留痕，批次、项目与 XLSX/CSV/原件交付包使用同一金额口径。

### PostgreSQL（第二阶段）

- `DATABASE_DRIVER=postgres` + `DATABASE_URL` 切换，SQLite 仍为默认；同一套业务代码与迁移执行器。
- 独立的 PostgreSQL 迁移（`migrations/postgres/`），保留历史 SQLite 迁移。
- 两种数据库的一致性覆盖：事务、唯一约束、金额整数分、票号前导零、日期与查询结果（测试断言完全相同）。
- 真实 PostgreSQL 上验证并发确认同票号只成功一次。
- 提供 SQLite → PostgreSQL 数据迁移命令（保留发票、项目、成员关系、操作记录与原件引用，核对记录数与 PDF 哈希）。
- 提供 PostgreSQL 逻辑备份 / 恢复与自动验收脚本，以及 `docker-compose.postgres.yml`。

### OIDC（第二阶段）

- `openid-client` 实现授权码流程 + PKCE，校验 state、nonce 与 ID Token；`state` 一次性消费，防重放。
- 按 `issuer + subject` 识别用户；同邮箱不会自动合并：已存在本地账号时要求输入本地密码显式确认绑定。
- 首个管理员：数据库无用户时，首个成功登录的统一身份用户自动成为管理员（`OIDC_BOOTSTRAP_ADMIN`）。
- `AUTH_MODE=oidc` 或显式 `OIDC_ENABLED=true` 开启 OIDC；`OIDC_ENABLED=false` 可关闭。
- 登录成功不等于授权：OIDC 新用户默认没有工作空间成员资格，管理员按邮箱添加成员后才可访问。
- 未知邮箱由 `OIDC_AUTO_REGISTER` 控制：`true` 自动建号待授权，`false` 拒绝登录；本地没有公开注册入口。
- OIDC 开启后可用 `LOCAL_LOGIN_ENABLED=false` 完全关闭密码登录；需要兜底管理员时设为 `true`。
- 权限差异与跨工作空间隔离沿用第一阶段规则。

### 邮箱自动导入（3A）

- 每个工作空间可配置一个 IMAP 邮箱与文件夹，支持测试连接、定时/立即同步、暂停与导入记录。
- 只读同步（不改变邮件已读状态），只保存 UIDVALIDITY/UID、Message-ID、主题、发件人与日期等元数据。
- 复用上传的校验、独立原件存储、识别队列与查重；发票来源显示为「邮箱」。
- 按邮件/文件夹/UIDVALIDITY/UID/附件标识记录进度，重复同步幂等；失败附件可单独重试。

### MCP Server（3B）

- `mcp-server/` 提供 stdio 桥接，外部 Agent 通过只读 Bearer 凭据访问。
- 五个只读工具：发票搜索、发票详情、疑似重复、项目汇总、待到账查询；支持筛选与分页。
- 凭据绑定工作空间、只读 scope，可过期与撤销；每次调用在服务端校验。

### 内置助手（3C）

- 页面内助手支持按项目/日期/状态查询、待到账、解释疑似重复与归类建议。
- 与 MCP 共用受权限约束的查询；金额由后端汇总，链接由服务端生成。
- 模型可选（OpenAI 兼容，默认关闭）；不可用时自动回退内置查询。
- 归类建议只读展示依据，用户确认后走现有归类与审计。

### 扫描件 OCR（DeepSeek OCR API）

- 主应用文字层优先；扫描件、混合 PDF 或缺少票号 / 日期 / 价税合计时，将 PDF 发送到 [DeepSeek OCR API](https://api-docs.deepseek.com/api/ocr/)（`/v1/tools/ocr`），按页返回文本与版面 token。
- OCR 补齐的字段标记来源 `ocr`，与文字层冲突进入待核对；重新识别保留人工确认值。
- API 超时 / 不可用 / 鉴权失败 / 输出截断 / 无文本 → 发票进入「识别失败」，可重试或手工录入。
- 默认关闭；启用时需显式配置 `OCR_ENABLED=true` 与 `OCR_API_KEY`，上传的 PDF 会发送到配置的 API 地址。
- 不再部署本地 OCR 服务、语言包或 OCR 容器；单个应用容器即可运行。

## 快速开始

### 方式一：Docker Compose + SQLite（默认）

```bash
cp .env.example .env
# 修改 .env：ADMIN_EMAIL / ADMIN_PASSWORD 必改
docker compose up -d --build
# 访问 http://127.0.0.1:8080
```

### 方式二：Docker Compose + PostgreSQL

```bash
cp .env.example .env
# 设置 POSTGRES_PASSWORD，并把 APP_BASE_URL 改成实际地址
docker compose -f docker-compose.postgres.yml up -d --build
```

### 方式三：原生 Node（无需 Docker）

```bash
node --version          # 需要 Node >= 24
npm install
cp .env.example .env
npm start               # http://127.0.0.1:8080
```

开发环境建议在 `.env` 使用独立的 `DATA_DIR=./data/dev`、`SQLITE_PATH=./data/dev/invoice.db`、
`INVOICE_STORAGE_DIR=./data/dev/files` 与 `APP_PORT=18080`，避免与验收实例共用数据库。管理员密码和数据库连接串
只写入本地 `.env` 或环境变量（`.env` 已被 `.gitignore` 忽略），不要提交到版本库。

### 可选：启用扫描件 OCR（DeepSeek OCR API）

在 `.env` 中配置：

```ini
OCR_ENABLED=true
OCR_API_URL=https://api.deepseek.com/v1/tools/ocr
OCR_API_KEY=你的 DeepSeek API Key
# 可选：text_recognition（默认）/ rich_layout_recognition
OCR_PURPOSE=text_recognition
OCR_TIMEOUT_MS=180000
```

不需要单独启动 OCR 服务或容器；主应用容器会直接调用外部 API。关闭 OCR 时，扫描件进入「识别失败」，可手工录入。

## 界面

| 台账 | 核对（原件 + 字段） |
| --- | --- |
| ![台账](screenshots/02-inbox.png) | ![核对](screenshots/03-detail.png) |

| OCR 扫描件核对 | 项目汇总 |
| --- | --- |
| ![OCR](screenshots/10-ocr-detail.png) | ![项目](screenshots/11-project-summary-phase2.png) |

## 测试与验收

```bash
npm run typecheck        # TypeScript 类型检查
npm run test:isolated    # 全部测试文件：独立进程 + 串行（Linux/容器推荐，99 项）
npm test                 # 同进程模式（历史入口；Linux 容器内可能停顿）
npm run test:e2e         # SQLite 全链路验收（78 项，临时数据目录）
npm run verify-backup    # SQLite 备份 → 恢复 → 校验记录与原件

npm run test:pg          # 仅 PostgreSQL 集成测试（需要可用的 PostgreSQL）
npm run dev:imap        # 本地演示 IMAP 服务器（testuser/testpass，1143）
npm run verify-backup:pg # PostgreSQL 备份恢复验收
```

### Linux 容器与代理

`npm run test:isolated` 使用 `--test-isolation=process --test-concurrency=1`，每个测试文件在独立子进程中串行执行，
不共享进程状态。这是 Linux 容器中已经验证的运行方式；原有 `npm test` 使用 `--test-isolation=none`，在同进程内执行，
容器里曾出现停顿，保留用于兼容。

测试会启动并访问 `127.0.0.1` 上的临时 HTTP / OCR / IMAP 服务。如果环境设置了 `HTTP_PROXY` / `HTTPS_PROXY`，
必须让回环地址绕过代理，否则本地请求会被转发到代理：

```bash
NO_PROXY=127.0.0.1,localhost,::1 \
no_proxy=127.0.0.1,localhost,::1 \
npm run test:isolated
```

如果代理仍拦截回环请求，可再显式关闭 Node 24 的 fetch 代理开关：

```bash
NODE_USE_ENV_PROXY=0 npm run test:isolated
```

### PostgreSQL 测试库

PostgreSQL 测试会重建目标库的 `public` schema，只能指向专用测试库，不要使用业务库：

```bash
PG_TEST_ADMIN_URL=postgres://postgres@127.0.0.1:55432/postgres \
PG_TEST_DATABASE=invoice_test_runner \
npm run test:isolated    # 也可只跑 npm run test:pg
```

`npm run pg:serve` 依赖 Windows 专用的 `@embedded-postgres/windows-x64`（已改为可选依赖）；Linux 请使用
Docker 或外部 PostgreSQL，并通过 `PG_TEST_ADMIN_URL` 提供连接。

真实 PostgreSQL 可用以下方式提供（详细步骤见[部署文档](docs/部署.md#10-postgresql-部署)）：

```bash
# Windows：本机零安装（可选依赖 @embedded-postgres/windows-x64）
npm run pg:serve
# 任意平台：Docker
docker compose -f docker-compose.postgres.yml up -d postgres
```

实测结果见 [验收报告](docs/验收报告.md) 与 [批次到账验收记录](docs/验收记录-批次到账.md)。

## 配置

所有配置通过环境变量注入，完整列表见 [.env.example](.env.example) 与 [部署文档](docs/部署.md#4-环境变量)。
常用项：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_HOST` / `APP_PORT` | `127.0.0.1` / `8080` | 仅监听本机回环地址 |
| `APP_BASE_URL` | `http://127.0.0.1:8080` | OIDC 回调与跳转使用 |
| `DATA_DIR` / `INVOICE_STORAGE_DIR` | `./data` / `./data/files` | 数据库目录 / 原件独立目录 |
| `DATABASE_DRIVER` | `sqlite` | `sqlite` 或 `postgres` |
| `DATABASE_URL` | — | PostgreSQL 连接串 |
| `AUTH_MODE` | `local` | `local` 或 `oidc`；兼容旧配置 |
| `OIDC_ENABLED` | 随 `AUTH_MODE=oidc` | 是否启用 OIDC；可在 local 模式下单独开启 |
| `LOCAL_LOGIN_ENABLED` | 随 OIDC 开关 | 是否保留本地密码登录 |
| `OIDC_AUTO_REGISTER` | `true` | 未知邮箱自动建号 / 拒绝登录 |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | — | OIDC 客户端配置 |
| `OCR_ENABLED` / `OCR_API_URL` / `OCR_API_KEY` | `false` / DeepSeek OCR 接口 / — | OCR 开关、接口与密钥 |
| `OCR_PURPOSE` / `OCR_TIMEOUT_MS` | `text_recognition` / `180000` | OCR 用途与超时 |
| `MAX_UPLOAD_MB` / `MAX_UPLOAD_FILES` / `MAX_PDF_PAGES` | 10 / 20 / 5 | 上传限制 |

## 数据与备份

- 数据库只保存文件引用、原始文件名、大小与 SHA-256；原件存放在独立目录（Docker 中为独立命名卷）。
- SQLite：`npm run backup` 生成一致性快照 + 原件 + `manifest.json`；`npm run restore -- <目录>` 校验后恢复。
- PostgreSQL：`npm run backup:pg` 导出业务表 JSON + 原件 + 清单；`npm run restore:pg -- <目录>` 校验后恢复。
- 从 SQLite 升级到 PostgreSQL：`npm run migrate:pg -- --sqlite ./data/invoice.db --postgres <url> --storage ./data/files`。
- SQLite 备份为整库一致性快照；PostgreSQL 备份/恢复与 SQLite→PostgreSQL 迁移的表清单已包含 `reimbursement_batches`、`reimbursement_batch_invoices`、`reimbursement_batch_events`。
- 升级前请先备份；迁移在启动时自动执行，修改历史迁移会导致启动被拒绝。

## 目录结构

```
src/
  config.ts            环境变量与 .env
  db/                  SQLite / PostgreSQL 适配、迁移执行器
  auth/                scrypt 密码、会话、Cookie、OIDC
  domain/              金额、票号、查重、发票、项目、报销、汇总
  pdf/                 文字层提取、票面字段解析、识别队列（含 OCR 回退）
  ocr/                 DeepSeek OCR API 客户端与版面 token 解析
  http/                路由、鉴权中间件、错误处理
public/                中文 SPA（原生 ESM，无构建步骤）
migrations/sqlite/     SQLite 迁移（保留历史）
migrations/postgres/   PostgreSQL 迁移
samples/               合成票据（含扫描件）与清单
scripts/               e2e、备份恢复、PG 迁移、样本生成
tests/                 单元、接口、PostgreSQL、OIDC、OCR 测试
docs/                  部署、数据模型、验收报告/记录、复用说明
```

## 权限边界

- **部署管理员**：通过环境变量配置数据库、OIDC 与 OCR / 云端凭据，应用内不可修改；云端能力默认关闭。
- **工作空间管理员**：成员增删改与角色调整、项目归档、发票删除。
- **成员**：上传、核对确认、归类、报销与到账登记、导出，仅限所属工作空间。
- 列表、详情、搜索、汇总、原件预览、下载与导出全部在后端按 `workspace_id` 校验；跨空间访问统一返回 404。

详细模型与权限矩阵见 [数据模型与权限边界](docs/数据模型与权限边界.md)。

## 已知限制

- 扫描件 OCR 依赖 DeepSeek OCR API；未启用、API 不可用或余额不足时，扫描件进入「识别失败」，可手工录入。
- OCR 对明细行表格的列切分能力有限：核心字段（票号、日期、金额、购销方）可靠，明细行以人工核对为准。
- 启用 OCR 后，上传的 PDF 会发送到配置的 API 地址；请按部署合规要求开启。
- 单实例部署；SQLite 模式不支持多副本同时写入。
- 票面解析按常见版式启发式提取，复杂版式可能需要人工修正。
- 报销批次已支持分次到账、更正/撤销与财务交付包；审批流、自动对账、Excel 模板、合并打印 PDF、审批通知尚未实现；视觉模型未接入。

## 许可证与归属

本项目代码以 MIT 许可证发布。票面字段与查重规则的设计参考了
[stone16/Invoice-Manager](https://github.com/stone16/Invoice-Manager)（MIT），未直接复制其 Python 代码；
合成票据内嵌 Noto Sans SC 字体子集（SIL OFL 1.1）。详见 [NOTICE](NOTICE.md) 与 [复用说明](docs/参考项目复用说明.md)。
