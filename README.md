# 票夹 · 发票管理与报销台账

面向个人与小团队的中文、自托管发票台账。优先支持中国数电发票与增值税电子发票 PDF，
把「上传 → 识别 → 核对 → 归类 → 查重 → 报销 → 到账 → 汇总 → 导出」做成一条闭环。

当前版本：**v0.4.2**——财务工作台 UI 重写。界面围绕高频核对与批量处理重新设计：
浅灰纸感底、深墨文字、松墨绿单一强调色；桌面侧栏 / 紧凑图标栏 / 移动底部导航；
台账筛选分页持久化、发票原件与字段并排核对、项目与报销批次统一四类金额口径。
原有数据库、API 与权限行为不变，SQLite 仍是默认模式，应用默认只监听 `127.0.0.1`。

![台账](docs/assets/ui-redesign/ledger-1440.png)

## 已实现

### 财务工作台 UI（v0.4.2）

- **设计系统**：统一的按钮、表单、状态徽标、间距、字号和等宽数字规范；票号可复制，金额右对齐。
- **框架与导航**：桌面侧栏、901–1199px 图标栏、≤900px 顶部工作空间 / 当前位置 + 底部五格导航；
  管理员成员 / 设置入口与普通成员权限分离。
- **台账**：上传作为主操作；搜索、快捷筛选、可展开高级筛选、生效条件芯片；每页 10 / 20 / 50；
  筛选与分页写入 sessionStorage，从详情返回后恢复；选中后浮出批量栏，显示逐票清单与影响张数。
- **核对**：桌面原件与字段并排，移动端切换；字段来源、冲突候选、缺失标记和重复提醒贴近字段；
  确认 / 重新识别 / 报销 / 到账动作随状态显示。
- **项目与批次**：统一票面合计、登记报销、待到账、实际到账四类口径；项目金额卡可筛选票据；
  新增批次总览页，草稿、登记、分次到账和四种导出均有清晰入口。
- **可访问性**：表单标签、键盘焦点、原生对话框焦点管理、Esc 关闭回到触发元素；空态、加载骨架和失败重试。

详见 [v0.4.2 发布说明](docs/releases/v0.4.2.md) 与 [UI 重写验收记录](docs/验收记录-UI重写.md)。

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

- 每个工作空间可配置一个 IMAP 邮箱与文件夹，支持测试连接、定时/立即同步、暂停与同步历史。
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

| 台账工作台 | 核对（原件 + 字段） |
| --- | --- |
| ![台账](docs/assets/ui-redesign/ledger-1440.png) | ![核对](docs/assets/ui-redesign/detail-focus-1440.png) |

| 报销批次 | 移动端台账 |
| --- | --- |
| ![批次详情](docs/assets/ui-redesign/batch-detail-1440.png) | ![移动端台账](docs/assets/ui-redesign/ledger-mobile-list-390.png) |

| 项目台账 | 助手 |
| --- | --- |
| ![项目台账](docs/assets/ui-redesign/project-detail-1440.png) | ![助手](docs/assets/ui-redesign/assistant-1440.png) |

更多页面：登录、成员、设置、批次总览和 1024 / 390 两档截图见
[UI 重写验收记录](docs/验收记录-UI重写.md#4-截图)。

## 文档

在线文档：<https://vilesmeier.github.io/invoice-manager/>（部署完成后以工作流输出的 `page_url` 为准）

文档源在 [`docs/`](docs/) 目录，使用 MkDocs Material 构建。GitHub Actions 工作流
[`mkdocs-pages.yml`](.github/workflows/mkdocs-pages.yml) 在 PR 指向 `master` 时运行
`mkdocs build --strict`；推送到 `master` 后构建并部署到 GitHub Pages（不使用 `gh-pages` 分支）。

### 首次启用 GitHub Pages

1. 打开仓库 **Settings → Pages**；
2. 在 **Build and deployment → Source** 选择 **GitHub Actions**；
3. 推送 `master`，或到 **Actions → Deploy MkDocs to GitHub Pages → Run workflow** 手动运行；
   只有 `master` 上的运行会部署；
4. 在运行详情的 `build` / `deploy` job 查看日志，`deploy` 输出的 `page_url` 即站点地址。

后续修改 `docs/**`、`mkdocs.yml`、`requirements-docs.txt` 或该工作流会自动构建部署。
需要重新部署时，在 Actions 中重新运行该工作流即可。本地预览：

```bash
python -m venv .venv
. .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements-docs.txt
mkdocs serve                  # http://127.0.0.1:8000/invoice-manager/
```

配置见 [`mkdocs.yml`](mkdocs.yml)，依赖见 [`requirements-docs.txt`](requirements-docs.txt)。常用入口：

- 新手：[快速开始](docs/quickstart.md) · [手动上传](docs/guide/upload.md)
- 部署：[部署指南](docs/部署.md) · [GHCR 镜像](docs/deploy/ghcr.md) · [配置参考](docs/configuration.md)
- 集成：[OIDC](docs/guide/oidc.md) · [DeepSeek OCR](docs/guide/ocr.md) · [MCP](docs/guide/mcp.md) · [助手](docs/guide/assistant.md)
- 排障与版本：[故障排查](docs/troubleshooting.md) · [版本与验证状态](docs/releases/index.md) · [v0.4.2 发布说明](docs/releases/v0.4.2.md)
- UI 验收：[UI 重写验收记录](docs/验收记录-UI重写.md) · [截图目录](docs/assets/ui-redesign/)

## 测试与验收

```bash
npm run typecheck
npm run test:isolated   # Linux / 容器推荐：独立进程 + 串行
npm run test:e2e
npm run verify-backup
```

PostgreSQL 测试需要专用测试库；容器、代理与测试库配置见[测试指南](docs/testing.md)。
v0.4.2 的实测结果、待联调项与历史版本见[版本与验证状态](docs/releases/index.md)。
本版本实际运行：`npm run typecheck` 通过，`npm run test:e2e` 78 / 78，
并在 Chromium 1440 / 1024 / 390 三档视口完成管理员与成员流程验收。

## 配置

所有配置通过环境变量注入。完整变量表、默认值、启动校验与密钥说明统一维护在
[配置参考](docs/configuration.md)，示例见 [.env.example](.env.example)。
修改后重启应用；密钥只放在本地 `.env` 或部署环境，不要提交到版本库。

## 数据与备份

- 数据库只保存文件引用、文件名、大小与 SHA-256；原件在独立目录（Docker 为独立命名卷），两者必须配套备份。
- SQLite 与 PostgreSQL 的备份、恢复、迁移命令见[部署指南 §6](docs/部署.md#6-备份与恢复)与 §10。
- 升级前先备份；迁移在启动时自动执行，修改历史迁移会导致启动被拒绝。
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
mcp-server/            只读 MCP stdio 桥接
deploy/                GHCR 单容器编排示例
tests/                 单元、接口、PostgreSQL、OIDC、OCR、邮箱、MCP、批次测试
docs/                  MkDocs 文档源（快速开始、用户指南、部署、集成、排障、版本）
mkdocs.yml             文档站配置
requirements-docs.txt  文档站构建依赖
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
- v0.4.2 的 UI 在 Chromium 桌面 / 平板 / 手机视口模拟验收，未覆盖真实 iOS / Android 设备与 Safari；
  生产静态资源缓存为 1 小时且文件名未做内容哈希，升级后需清理 CDN / 代理缓存。
- OIDC 真实 IdP、IMAP 实际同步与外部 MCP 客户端未在本次 UI 浏览器验收中联调。

## 许可证与归属

本项目代码以 MIT 许可证发布。票面字段与查重规则的设计参考了
[stone16/Invoice-Manager](https://github.com/stone16/Invoice-Manager)（MIT），未直接复制其 Python 代码；
合成票据内嵌 Noto Sans SC 字体子集（SIL OFL 1.1）。详见 [NOTICE](NOTICE.md) 与 [复用说明](docs/参考项目复用说明.md)。
