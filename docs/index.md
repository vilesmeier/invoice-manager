# 票夹 · 发票管理与报销台账

面向个人与小团队的中文、自托管发票台账。把「上传 → 识别 → 核对 → 归类 → 查重 → 报销 → 到账 → 导出」
做成一条闭环，数据默认只留在你自己的服务器上。

[快速开始](quickstart.md){ .md-button .md-button--primary }
[用户指南](guide/upload.md){ .md-button }
[集成指南](guide/integrations/index.md){ .md-button }
[GitHub 仓库](https://github.com/vilesmeier/invoice-manager){ .md-button }

![票夹台账工作台](assets/ui-redesign/ledger-1440.png)

## 适合谁

- **个人报销**：发票散落在邮箱、聊天工具和下载目录，需要按项目归集、查重、追待到账。
- **小团队财务/行政**：多人上传同一批票据，需要工作空间隔离、成员权限与统一的报表口径。
- **自托管用户**：希望数据留在自己的机器上，SQLite 开箱即用，需要时再切换 PostgreSQL / OIDC。
- **自动化场景**：通过只读 MCP 把台账接给外部 Agent，或在页面内用助手查询与归类。

## 一条完整的处理链路

1. **入库**：手动上传 PDF 或从 IMAP 邮箱自动导入；文件校验后写入独立原件目录，记录 SHA-256。
2. **识别**：优先读取票面文字层；扫描件在启用 OCR 时发送到 DeepSeek OCR API。金额统一为整数分，
   票号按字符串保存。
3. **核对**：逐字段确认票种、票号、日期、购销方与金额；冲突与来源一并展示，确认时执行票号查重。
4. **归类**：归入项目或留在收件箱；项目是汇总、批次与报表的统计口径。
5. **报销**：单票登记，或把同一项目的多张票组成报销批次一次登记。
6. **到账**：按笔登记到账并分配到发票；未结清显示「部分到账」，结清后为「已到账」。
7. **导出**：按筛选导出 CSV，或为已登记批次生成 XLSX、原件 ZIP 与组合交付包。

![核对：原件与字段同屏](assets/ui-redesign/detail-focus-1440.png)

## 财务工作台界面（v0.4.2）

界面围绕**高频核对与批量处理**重新设计，所有页面共用一套浅色纸感底、深墨文字、松墨绿强调色和语义状态徽标。
桌面使用固定侧栏，901–1199px 收为图标栏，≤900px 使用顶部工作空间 / 当前位置与底部五格导航。

| 台账：上传、筛选与批量 | 核对：原件与字段并排 |
| --- | --- |
| ![台账](assets/ui-redesign/ledger-1440.png) | ![核对](assets/ui-redesign/detail-focus-1440.png) |

| 报销批次：登记与分次到账 | 移动端：可操作的票据列表 |
| --- | --- |
| ![批次详情](assets/ui-redesign/batch-detail-1440.png) | ![移动端台账](assets/ui-redesign/ledger-mobile-list-390.png) |

- 台账搜索、快捷筛选和高级筛选会以可移除芯片显示；筛选、页码与每页数量在从详情返回后保留。
- 勾选票据后浮出批量栏，列出逐票清单、影响张数和合计金额。
- 核对页在桌面并排展示原件与字段，移动端切换「查看原件 / 核对字段」；来源、冲突与缺失提示贴近字段。
- 项目与批次统一展示「票面价税合计 / 登记报销 / 待到账 / 实际到账」；项目金额卡可直接筛选对应票据。
- 新增批次总览页；草稿、登记、分次到账与四种导出入口集中在批次详情。
- 表单标签、键盘焦点、移动端无横向溢出、加载骨架与失败重试均已纳入验收。

完整说明与三档截图：[UI 重写验收记录](验收记录-UI重写.md)；发布信息：[v0.4.2 发布说明](releases/v0.4.2.md)。

## 核心能力

<div class="grid cards" markdown>

-   :material-file-upload:{ .lg .middle } __上传与识别__

    ---

    拖拽批量上传，按 SHA-256 拦截重复文件；文字层优先，扫描件回退 DeepSeek OCR。

    [:octicons-arrow-right-24: 手动上传](guide/upload.md)

-   :material-shield-search:{ .lg .middle } __核对与查重__

    ---

    原件与字段同屏核对；确认时按 20 位票号或「发票代码 + 号码」精确查重，并有疑似重复提示。

    [:octicons-arrow-right-24: 人工核对](guide/review.md)

-   :material-wallet:{ .lg .middle } __批次与分次到账__

    ---

    同项目多票组成批次，一次登记、按笔到账，支持部分到账、更正与撤销留痕。

    [:octicons-arrow-right-24: 报销批次与交付包](guide/reimbursement-batches.md)

-   :material-email:{ .lg .middle } __邮箱自动导入__

    ---

    绑定 IMAP 邮箱只读同步 PDF 附件，复用上传校验、识别队列与查重，重复同步幂等。

    [:octicons-arrow-right-24: 邮箱导入](guide/mail-import.md)

-   :material-robot:{ .lg .middle } __MCP 与助手__

    ---

    只读 MCP 让外部 Agent 查询台账；内置助手支持查询、待到账与归类建议，模型不可用时自动降级。

    [:octicons-arrow-right-24: 集成指南](guide/integrations/index.md)

-   :material-database:{ .lg .middle } __自托管与双数据库__

    ---

    SQLite 默认，PostgreSQL 按环境变量切换；GHCR 镜像或源码构建均可部署，备份恢复有脚本。

    [:octicons-arrow-right-24: 部署指南](部署.md)

</div>

## 运行方式

| 能力 | 默认 | 说明 |
| --- | --- | --- |
| 数据库 | SQLite | `DATABASE_DRIVER=postgres` 切换到 PostgreSQL |
| 登录 | 本地密码 | 可启用 OIDC；新用户需要工作空间授权 |
| 扫描件 OCR | 关闭 | 启用后需要识别的 PDF 会发送到 DeepSeek OCR 接口 |
| 邮箱导入 | 关闭 | 管理员配置 IMAP 账号与首次同步起点 |
| 内置助手 | 关闭 | OpenAI 兼容模型；不可用时回退内置查询 |
| MCP | 按需 | 创建只读凭据后由 MCP 客户端启动 stdio 桥接 |
| 部署 | 单实例 | GHCR 镜像、源码 Compose 或原生 Node |

## 版本与验证

- 当前推荐版本：**v0.4.2**（2026-12-10 发布，财务工作台 UI 重写，无数据库 / API / 权限变更）；
- `npm run typecheck` 通过，`npm run test:e2e` 78 / 78（SQLite 全链路）；
- Chromium 1440 / 1024 / 390 三档视口、九条路由与管理员 / 成员流程已浏览器验收；
- 已知限制与历史版本见[版本与验证状态](releases/index.md)与[v0.4.2 发布说明](releases/v0.4.2.md)。

## 文档导航

- 第一次使用：[快速开始](quickstart.md) · [手动上传](guide/upload.md) · [用合成票据试跑](quickstart.md#用合成票据体验)
- 日常操作：[识别与重新识别](guide/recognition.md) · [查重规则](guide/dedupe.md) · [项目与归类](guide/projects.md)
- 报销与导出：[报销与到账](guide/reimbursement.md) · [报销批次与交付包](guide/reimbursement-batches.md)
- 部署与配置：[部署指南](部署.md) · [GHCR 镜像部署](deploy/ghcr.md) · [配置参考](configuration.md)
- 集成：[OIDC](guide/oidc.md) · [DeepSeek OCR](guide/ocr.md) · [MCP](guide/mcp.md) · [助手](guide/assistant.md)
- 排障与版本：[故障排查](troubleshooting.md) · [版本与验证状态](releases/index.md)
- 参与开发：[参与开发](development.md) · [测试指南](testing.md)

## 许可证

本项目代码以 MIT 许可证发布。票面字段与查重规则的设计参考了
[stone16/Invoice-Manager](https://github.com/stone16/Invoice-Manager)，未直接复制其 Python 代码；
合成票据内嵌 Noto Sans SC 字体子集（SIL OFL 1.1）。详见
[NOTICE](https://github.com/vilesmeier/invoice-manager/blob/master/NOTICE.md) 与
[参考项目复用说明](参考项目复用说明.md)。
