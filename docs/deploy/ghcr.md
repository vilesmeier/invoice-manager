# GHCR 镜像部署

如果不想在服务器上构建镜像，可以直接拉取 GitHub Actions 发布到 GitHub Container Registry（GHCR）
的镜像。仓库内的 `deploy/docker-compose.yml` 就是这种单容器编排：只拉镜像，不构建。

本文与[部署指南](../部署.md)的区别：

| 方式 | 使用文件 | 是否需要构建 | 适用场景 |
| --- | --- | --- | --- |
| GHCR 镜像 | `deploy/docker-compose.yml` | 否，`docker compose pull` | 生产服务器、无源码构建环境 |
| 源码构建 | 根目录 `docker-compose.yml` | 是，`docker compose up -d --build` | 开发、定制修改、离线环境 |
| 原生 Node | `npm start` | 否 | 本机试用、调试 |

## 已发布镜像

工作流 `.github/workflows/docker-publish.yml` 在 GitHub Release 发布后构建并推送镜像。
当前可从 GHCR 拉取的标签（2026-12-09 核对）：

| 标签 | 含义 | 建议 |
| --- | --- | --- |
| `v0.4.1` | 对应 GitHub Release `v0.4.1` 的稳定版本 | **生产环境固定使用** |
| `latest` | 最近一次稳定 Release（非预发布） | 跟随最新稳定版 |
| `master` | 默认分支构建 | 仅用于尝鲜/验证，不保证稳定 |

```text
ghcr.io/vilesmeier/invoice-manager:v0.4.1
ghcr.io/vilesmeier/invoice-manager:latest
ghcr.io/vilesmeier/invoice-manager:master
```

!!! note "标签以实际发布为准"

    `deploy/.env.example` 里的 `INVOICE_IMAGE` 默认指向 `:master`，只是可运行的示例。
    生产部署请改为具体的 Release 标签（如 `:v0.4.1`），避免默认分支变化带来意外升级。
    镜像标签与构建记录可以在仓库的 **Packages** 页面与 **Actions** 中核对。

## 快速部署

```bash
git clone https://github.com/vilesmeier/invoice-manager.git
cd invoice-manager

cp deploy/.env.example deploy/.env
# 至少修改：
#   INVOICE_IMAGE=ghcr.io/vilesmeier/invoice-manager:v0.4.1
#   ADMIN_EMAIL / ADMIN_PASSWORD / WORKSPACE_NAME
#   APP_BASE_URL（通过域名访问时改成对外地址）

docker compose -f deploy/docker-compose.yml --env-file deploy/.env pull
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d

curl http://127.0.0.1:8080/healthz
```

浏览器打开 <http://127.0.0.1:8080>，用 `deploy/.env` 中的管理员账号登录。

### 如果拉取失败

公共仓库的 GHCR 包通常可以匿名拉取。如果返回 `denied` 或 `unauthorized`：

```bash
# 使用有 read:packages 权限的 GitHub PAT
echo "$CR_PAT" | docker login ghcr.io -u <你的 GitHub 用户名> --password-stdin
```

如果包被设为私有，需要在 GitHub 包设置中调整可见性，或让部署服务器登录后再拉取。
宿主机架构与镜像不一致时（例如 ARM 服务器），请改用[从源码构建](../部署.md#2-方式一docker-compose源码构建)。

## 数据、端口与卷

`deploy/docker-compose.yml` 的默认行为：

| 项 | 值 |
| --- | --- |
| 容器内监听 | `0.0.0.0:8080`（由 `APP_HOST` / `APP_PORT` 覆盖） |
| 宿主机端口 | `127.0.0.1:8080:8080`，默认只允许本机访问 |
| 数据库 | 命名卷 `invoice-ledger-db` → `/data`（SQLite `invoice.db`） |
| 原件 | 命名卷 `invoice-ledger-files` → `/files` |
| 重启策略 | `unless-stopped` |
| 健康检查 | 容器内请求 `/healthz` |
| 日志 | `json-file`，单文件 10 MB、保留 3 个 |

数据在命名卷中，`docker compose down`（不带 `-v`）不会删除数据；带 `-v` 会删除卷，执行前务必确认。

## 升级

```bash
# 1. 先备份数据库与原件（命名卷或应用内备份）
docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec invoice-ledger \
  node scripts/backup.mjs /data/tmp-backup
docker cp invoice-ledger:/data/tmp-backup ./backup-$(date +%F)

# 2. 修改 deploy/.env 中的 INVOICE_IMAGE 为新版本
docker compose -f deploy/docker-compose.yml --env-file deploy/.env pull
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d

# 3. 核对
curl http://127.0.0.1:8080/healthz
docker compose -f deploy/docker-compose.yml --env-file deploy/.env logs -f invoice-ledger
```

启动时自动执行尚未应用的数据库迁移；升级前请先备份，迁移失败会回滚单个迁移。
完整备份、恢复与 PostgreSQL 迁移见[部署指南](../部署.md)。

## 反向代理与 HTTPS

容器仍只发布到 `127.0.0.1`。需要域名访问时，在前面加 Nginx / Caddy 反向代理并启用 HTTPS，
同时：

- 把 `APP_BASE_URL` 改成对外地址；
- 把 `COOKIE_SECURE` 设为 `true`；
- 允许较大的请求体（对应 `MAX_UPLOAD_MB`）；
- 正确传递 `X-Forwarded-*`。

Nginx 示例见[部署指南 §8](../部署.md#8-反向代理与-https)。

## 验证清单

- [ ] `docker compose ... ps` 显示容器 `healthy`
- [ ] `curl http://127.0.0.1:8080/healthz` 返回 `200`
- [ ] 能用管理员账号登录
- [ ] 上传一张合成票据并确认并入账
- [ ] 重启容器后数据仍在（卷未丢失）
- [ ] 通过反向代理访问时 Cookie 正常、上传大小限制符合预期

## 常见失败

| 现象 | 处理 |
| --- | --- |
| `pull access denied` | 登录 GHCR，或确认包可见性与标签存在 |
| `no matching manifest` | 宿主机架构与镜像不一致；改用源码构建 |
| 容器反复重启 | 查看 `logs`；确认 `.env` 中 `ADMIN_PASSWORD` 至少 8 位、卷可写 |
| 健康检查 503 | 看 `/healthz` 返回的 `checks`，多为卷权限或数据库损坏 |
| 端口被占用 | 修改 compose 中的宿主机端口映射，或释放 8080 |
| 页面能开但登录后 404 | 检查 `APP_BASE_URL` 是否与访问地址一致（影响 OIDC 与链接） |
