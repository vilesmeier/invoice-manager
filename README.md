# 票夹 · 发票管理与报销台账

面向个人与小团队的中文、自托管发票台账。优先支持中国数电发票与增值税电子发票 PDF，
把「上传 → 识别 → 核对 → 归类 → 查重 → 报销 → 到账 → 汇总 → 导出」做成一条闭环。

当前版本：**第一阶段（v0.1.0）**，使用 SQLite 单实例运行，应用默认只监听 `127.0.0.1`。

![台账](screenshots/02-inbox.png)

## 已实现（第一阶段）

- **登录与工作空间**：邮箱 + 密码登录，工作空间作为数据隔离边界，管理员 / 成员两种角色；成员管理、密码重置、会话撤销。OIDC 的数据列已预留（`oidc_issuer` + `oidc_subject`）。
- **发票入库**：拖拽 / 批量上传 PDF，SHA-256 去重，页数与大小限制，异步识别（待处理 → 识别中 → 待核对 / 识别失败 → 已确认），失败可重试或手工录入。
- **票面识别**：读取 PDF 文字层，提取票种、发票代码 / 号码、开票日期、购销双方名称与税号、不含税金额、税额、价税合计、明细行、备注、开票人；票号按字符串保存并保留前导零；红字负数金额保留符号；金额一律整数分。
- **人工核对**：原件与字段同屏，逐字段标注识别来源（PDF 文字层 / 人工），展示冲突与缺失项，确认时写入查重键。
- **查重**：同一工作空间跨项目；上传时按文件 SHA-256 拦截完全相同的 PDF；确认时按数电 20 位票号或「发票代码 + 号码」精确查重，并由数据库唯一索引防止并发重复入账；同销方 + 同日期 + 同金额给出疑似重复提示。
- **项目与报销**：项目创建 / 编辑 / 归档，批量归类；识别状态与报销状态分开管理；「已报销（待到账）」登记报销日期与金额，「已到账」登记到账日期与实际到账金额；每次变更记录操作人、时间与前后值。
- **汇总与导出**：项目按状态汇总已确认发票张数、票面合计、已登记报销、待到账、实际到账；按当前筛选导出 CSV（UTF-8 BOM，Excel 可直接打开）。
- **部署**：Dockerfile、Docker Compose（SQLite + 命名卷）、`.env.example`、中文部署文档、健康检查、备份 / 恢复脚本与自动验收。

**尚未接入（第二阶段）**：PostgreSQL、OIDC 登录、本地 OCR（扫描件）、视觉模型接口；报销批次、Excel 模板、合并打印 PDF、原件 ZIP、分次到账与审批通知在后续迭代。

## 快速开始

### 方式一：Docker Compose（推荐）

```bash
cp .env.example .env
# 修改 .env：ADMIN_EMAIL / ADMIN_PASSWORD 必改
docker compose up -d --build
# 访问 http://127.0.0.1:8080 ，用 .env 中的管理员账号登录
```

数据分别存放在 `invoice-ledger-db` 与 `invoice-ledger-files` 两个命名卷中，容器重建不会丢数据。
详见 [中文部署文档](docs/部署.md)。

### 方式二：原生 Node（无需 Docker）

```bash
node --version          # 需要 Node >= 24
npm install
cp .env.example .env    # 修改管理员账号
npm start               # http://127.0.0.1:8080
```

首次启动会自动建表、创建默认工作空间与管理员。合成票据在 `samples/`，可直接拖入页面体验。

## 界面

| 台账 | 核对（原件 + 字段） |
| --- | --- |
| ![台账](screenshots/02-inbox.png) | ![核对](screenshots/03-detail.png) |

| 项目汇总 | 成员管理 |
| --- | --- |
| ![项目](screenshots/05-project-detail.png) | ![成员](screenshots/06-members.png) |

## 测试与验收

```bash
npm test              # 单元 + 接口测试（27 项）
npm run test:e2e      # 真实 HTTP 全链路验收（59 项，自动使用临时数据目录）
npm run verify-backup # 备份 → 恢复 → 校验记录与原件（scripts/verify-backup.mjs）
```

实测结果见 [验收报告](docs/验收报告.md)。

## 配置

所有配置通过环境变量注入，完整列表见 [.env.example](.env.example) 与 [部署文档](docs/部署.md#4-环境变量)。
常用项：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_HOST` / `APP_PORT` | `127.0.0.1` / `8080` | 仅监听本机回环地址 |
| `DATA_DIR` | `./data` | 数据库目录 |
| `INVOICE_STORAGE_DIR` | `./data/files` | 原始 PDF 独立挂载目录 |
| `SQLITE_PATH` | `./data/invoice.db` | SQLite 文件路径 |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | — | 首次启动创建的管理员 |
| `MAX_UPLOAD_MB` / `MAX_UPLOAD_FILES` / `MAX_PDF_PAGES` | 10 / 20 / 5 | 上传限制 |
| `OCR_ENABLED` / `VISION_ENABLED` | `false` | 第二阶段能力开关，默认关闭 |

## 数据与备份

- 数据库只保存文件引用、原始文件名、大小与 SHA-256；原件存放在独立目录（Docker 中为独立命名卷）。
- `npm run backup` 生成 SQLite 一致性快照 + 原件副本 + `manifest.json`（逐文件 SHA-256）。
- `npm run restore -- <备份目录>` 校验后恢复；默认拒绝覆盖已有数据库，需要 `--force`。
- 升级前请先备份；迁移在启动时自动执行，已执行迁移的校验和会被记录，修改历史迁移会拒绝启动。

## 目录结构

```
src/
  config.ts            环境变量与 .env
  db/                  SQLite 适配与迁移执行器
  auth/                scrypt 密码、会话、Cookie
  domain/              金额、票号、查重、发票、项目、报销、汇总
  pdf/                 文字层提取、票面字段解析、识别队列
  http/                路由、鉴权中间件、错误处理
public/                中文 SPA（原生 ESM，无构建步骤）
migrations/sqlite/     数据库迁移
samples/               合成票据 PDF 与清单
scripts/               e2e、备份恢复、演示数据、样本生成
tests/                 单元测试与接口集成测试
docs/                  部署、数据模型、验收报告、复用说明
```

## 权限边界

- **部署管理员**：通过环境变量配置识别服务与云端 AI 凭据，应用内不可修改；云端能力默认关闭。
- **工作空间管理员**：成员增删改与角色调整、项目归档、发票删除。
- **成员**：上传、核对确认、归类、报销与到账登记、导出，仅限所属工作空间。
- 列表、详情、搜索、汇总、原件预览、下载与导出全部在后端按 `workspace_id` 校验；跨空间访问统一返回 404，不泄露对象是否存在。

详细模型与权限矩阵见 [数据模型与权限边界](docs/数据模型与权限边界.md)。

## 已知限制

- 仅支持 PDF 文字层；扫描件会进入「识别失败」，需手工录入（OCR 在第二阶段）。
- 单实例部署；SQLite 模式不支持多副本同时写入。
- 票面解析按常见版式启发式提取，复杂版式可能需要人工修正；明细行在列间距过窄时会跳过而不是写入错误数据。
- 报销批次、Excel 模板、合并打印 PDF、原件 ZIP、分次到账、审批通知尚未实现。

## 许可证与归属

本项目代码以 MIT 许可证发布。票面字段与查重规则的设计参考了
[stone16/Invoice-Manager](https://github.com/stone16/Invoice-Manager)（MIT），未直接复制其 Python 代码；
合成票据内嵌 Noto Sans SC 字体子集（SIL OFL 1.1）。详见 [NOTICE](NOTICE.md) 与 [复用说明](docs/参考项目复用说明.md)。
