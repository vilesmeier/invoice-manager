# 快速开始

最短路径：准备 `.env`，用 Docker Compose 启动，登录后上传合成票据走一遍「核对 → 归类 → 报销」。
更完整的部署、备份、反向代理与 PostgreSQL 说明见[部署指南](部署.md)。

## 前置条件

| 方式 | 需要 |
| --- | --- |
| Docker Compose（推荐） | Docker Engine 24+ 与 Docker Compose v2 |
| GHCR 镜像 | 能访问 `ghcr.io` 的 Docker 环境 |
| 原生 Node | Node.js ≥ 24（原生 TypeScript 类型擦除与 `node:sqlite`，无构建步骤） |

应用默认只监听 `127.0.0.1`。需要远程访问时，请加反向代理与 HTTPS，见[反向代理与 HTTPS](部署.md#8-反向代理与-https)。

界面在桌面使用左侧栏，1024px 左右收为图标栏，手机上使用顶部工作空间 / 当前位置与底部导航。
登录后从「台账」开始上传与核对。

## 最短启动步骤

=== "Docker Compose（源码构建）"

    ```bash
    git clone https://github.com/vilesmeier/invoice-manager.git
    cd invoice-manager
    cp .env.example .env
    # 修改 .env：ADMIN_EMAIL / ADMIN_PASSWORD（密码至少 8 位）
    docker compose up -d --build
    curl http://127.0.0.1:8080/healthz
    ```

    浏览器打开 <http://127.0.0.1:8080>，使用 `.env` 中的管理员账号登录。

=== "GHCR 镜像（不构建）"

    ```bash
    git clone https://github.com/vilesmeier/invoice-manager.git
    cd invoice-manager
    cp deploy/.env.example deploy/.env
    # 修改 deploy/.env：INVOICE_IMAGE=ghcr.io/vilesmeier/invoice-manager:v0.4.1
    # 以及 ADMIN_EMAIL / ADMIN_PASSWORD
    docker compose -f deploy/docker-compose.yml --env-file deploy/.env pull
    docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d
    ```

    镜像标签、升级与验证清单见[GHCR 镜像部署](deploy/ghcr.md)。

=== "原生 Node"

    ```bash
    node --version          # 需要 >= 24
    npm install
    cp .env.example .env
    npm start               # http://127.0.0.1:8080
    ```

    默认数据目录 `./data`：数据库 `./data/invoice.db`，原件 `./data/files`。

!!! warning "先改默认账号"

    `.env.example` 中的 `ADMIN_PASSWORD` 只是占位值。首次启动前必须改成足够长的密码；
    管理员账号仅在数据库中没有该用户时创建。启动后请在「成员」中重置密码并新增实际账号。

## 首次登录

1. 打开 <http://127.0.0.1:8080>；
2. 使用 `ADMIN_EMAIL` / `ADMIN_PASSWORD` 登录；
3. 首次登录后建议：
   - 在「成员」中新增实际使用的账号与角色；
   - 重置默认管理员密码；
   - 如需单点登录，按[OIDC](guide/oidc.md)配置后再关闭密码登录。

![登录](assets/ui-redesign/login-1440.png)

登录后进入台账工作台：

![台账工作台](assets/ui-redesign/ledger-1440.png)

## 用合成票据体验

仓库的 `samples/` 目录全部是脚本生成的**合成票据，不是真实发票**，适合第一次试跑。
已随仓库提供时直接上传即可；缺失时可用 `npm run samples` 重新生成。

### 1. 上传三张票

在「台账」页点击页头「上传发票」或把 PDF 拖入上传卡：

| 文件 | 预期 |
| --- | --- |
| `samples/digital-normal-catering.pdf` | 数电普票，价税合计 106.00 |
| `samples/vat-electronic-normal-hotel.pdf` | 增值税电子普通发票，价税合计 318.00 |
| `samples/digital-special-red.pdf` | 红字专票，价税合计 -113.00 |

等待状态进入「待核对」。

### 2. 核对并确认

打开发票详情，对照原件检查字段并点击「确认并入账」。三张票应进入「已确认」。

### 3. 体验查重

再上传 `samples/digital-normal-catering-copy.pdf`（与第一份字节相同），应提示「重复文件」。
上传 `samples/digital-normal-catering-reissued.pdf`（字节不同、票号相同），确认时应返回 `409`。
规则见[查重规则](guide/dedupe.md)。

### 4. 归类与报销

1. 在「项目」新建项目，或在台账勾选发票「归入项目」；
2. 在项目详情勾选两张已确认发票，创建报销批次；
3. 登记报销，再登记一笔到账并逐票分配；
4. 查看批次汇总的「票面合计 / 登记报销 / 已到账 / 待到账」；
5. 下载批次 CSV、XLSX、原件 ZIP 或财务交付包。

完整示例（三张各 100 元的合成票）见[报销批次与交付包](guide/reimbursement-batches.md#三张合成票示例)。

## 可选：切换到 PostgreSQL

```bash
cp .env.example .env
# 设置 POSTGRES_PASSWORD，并把 APP_BASE_URL 改成实际地址
docker compose -f docker-compose.postgres.yml up -d --build
```

已有 SQLite 数据时，按[部署指南 §10](部署.md#10-postgresql-部署)先备份再迁移。

## 接下来

- 每项能力：[手动上传](guide/upload.md) · [识别](guide/recognition.md) · [核对](guide/review.md) · [项目](guide/projects.md)
- 配置数据库、OIDC、OCR、邮箱与助手：[配置参考](configuration.md)
- 部署与运维：[部署指南](部署.md) · [GHCR 镜像部署](deploy/ghcr.md)
- 出问题：[故障排查](troubleshooting.md)

!!! tip "看日志"

    Docker 方式用 `docker compose logs -f invoice-ledger`，原生方式看终端输出。
    `GET /healthz` 返回 `503` 时，响应会指出数据库或原件目录的具体检查项。
