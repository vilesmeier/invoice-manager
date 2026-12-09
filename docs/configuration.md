# 配置参考

票夹的所有行为都由环境变量控制。应用启动时读取当前工作目录下的 `.env`（存在时），
但**不会覆盖已经存在的环境变量**——所以在 Docker Compose、systemd 或 CI 中注入的值优先。
修改配置后需要重启应用。

本文是配置项的**唯一维护入口**：部署指南只保留链接，README 只保留项目简介与快速启动。
完整示例见仓库根目录的 `.env.example`；GHCR 部署的 `INVOICE_IMAGE` 属于编排变量，见
[GHCR 镜像部署](deploy/ghcr.md)。生产环境不要把 `.env` 提交到版本库。

## 运行与路径

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `NODE_ENV` | `development` | 生产环境设为 `production` |
| `APP_HOST` | `127.0.0.1` | 监听地址；默认只允许本机访问 |
| `APP_PORT` | `8080` | 监听端口 |
| `APP_BASE_URL` | `http://<APP_HOST>:<APP_PORT>` | 生成 OIDC 回调、MCP 链接等对外地址；反向代理时填对外 URL |
| `PUBLIC_DIR` | `./public` | 前端静态文件目录 |
| `DATA_DIR` | `./data` | 数据目录（数据库、临时文件） |
| `SQLITE_PATH` | `<DATA_DIR>/invoice.db` | SQLite 数据库文件 |
| `INVOICE_STORAGE_DIR` | `<DATA_DIR>/files` | PDF 原件目录，建议独立挂载 |
| `APP_VERSION` | `0.3.0` | 写入财务交付包与 `/api/meta` 的版本号；未设置时使用代码内默认值 |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |

## 数据库

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DATABASE_DRIVER` | `sqlite` | `sqlite` 或 `postgres` |
| `DATABASE_URL` | — | PostgreSQL 连接串；`postgres` 模式必填 |
| `DATABASE_SSL` | `false` | 托管数据库通常需要开启 |
| `DATABASE_POOL_MAX` | `10` | 连接池上限 |

`DATABASE_DRIVER=postgres` 但缺少 `DATABASE_URL` 时应用拒绝启动。两种驱动共用同一套业务代码与
迁移执行器，迁移文件分别位于 `migrations/sqlite/` 与 `migrations/postgres/`。

## 登录、会话与首次管理员

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `AUTH_MODE` | `local` | `local` 或 `oidc`；兼容旧配置 |
| `OIDC_ENABLED` | 随 `AUTH_MODE=oidc` | 可独立开关 OIDC |
| `LOCAL_LOGIN_ENABLED` | 随 OIDC 开关 | OIDC 下是否保留密码登录；全都关闭会拒绝启动 |
| `SESSION_COOKIE_NAME` | `invoice_sid` | 会话 Cookie 名 |
| `SESSION_DAYS` | `14` | 会话有效期（天） |
| `COOKIE_SECURE` | `false` | HTTPS 反向代理下必须设为 `true` |
| `ADMIN_EMAIL` | `admin@example.com` | 首次启动创建的管理员邮箱 |
| `ADMIN_PASSWORD` | — | 管理员密码，至少 8 位 |
| `ADMIN_NAME` | `管理员` | 管理员显示名 |
| `WORKSPACE_NAME` | `默认工作空间` | 首次启动创建的工作空间名 |

首次管理员只在数据库中没有该用户时创建，且要求本地登录可用。创建后请在「成员」中重置密码。

## OIDC

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `OIDC_ISSUER` | — | 启用 OIDC 时必填 |
| `OIDC_CLIENT_ID` | — | 启用 OIDC 时必填 |
| `OIDC_CLIENT_SECRET` | — | 机密客户端需要 |
| `OIDC_REDIRECT_URI` | `${APP_BASE_URL}/api/auth/oidc/callback` | 必须与 IdP 登记一致 |
| `OIDC_SCOPES` | `openid email profile` | 请求的 scope |
| `OIDC_AUTO_REGISTER` | `true` | 未知邮箱是否自动建号；`false` 时拒绝登录 |
| `OIDC_BOOTSTRAP_ADMIN` | `true` | 空库时首个登录者成为管理员 |
| `OIDC_BUTTON_LABEL` | `使用统一登录` | 登录页按钮文案 |

启用 OIDC 时缺少 issuer 或 client id 会拒绝启动。OIDC 登录成功不代表有数据权限：
新用户默认没有工作空间成员资格，需要管理员按邮箱添加。同邮箱不会自动合并，必须输入本地密码确认绑定。

## 上传与识别

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `MAX_UPLOAD_MB` | `10` | 单个 PDF 大小上限 |
| `MAX_UPLOAD_FILES` | `20` | 单次上传文件数上限 |
| `MAX_PDF_PAGES` | `5` | 单个 PDF 页数上限 |
| `RECOGNITION_CONCURRENCY` | `2` | 识别队列并发数 |
| `RECOGNITION_MIN_TEXT_CHARS` | `30` | 判定「有文字层」的最少字符数 |

## 扫描件 OCR

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `OCR_ENABLED` | `false` | 总开关；开启后 PDF 会发送到 OCR 接口 |
| `OCR_API_URL` | `https://api.deepseek.com/v1/tools/ocr` | DeepSeek OCR 接口 |
| `OCR_API_KEY` | — | API Key；留空时回退 `DEEPSEEK_API_KEY` |
| `OCR_PURPOSE` | `text_recognition` | 或 `rich_layout_recognition` |
| `OCR_TIMEOUT_MS` | `180000` | 单次请求超时 |

`OCR_ENABLED=true` 时缺少地址或密钥会拒绝启动；`OCR_PURPOSE` 只接受上述两个值。

## 视觉模型（预留）

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `VISION_ENABLED` | `false` | 预留开关，当前阶段未接入识别流程 |
| `VISION_BASE_URL` / `VISION_MODEL` / `VISION_API_KEY` | — | 预留的视觉模型配置 |

## 邮箱自动导入

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `MAIL_CREDENTIAL_KEY` | — | 加密邮箱密码的密钥，至少 16 字符；保存密码前必须配置 |
| `MAIL_SCHEDULER_ENABLED` | `true` | 是否启用定时同步 |
| `MAIL_DEFAULT_INTERVAL_MINUTES` | `15` | 新建邮箱账号的默认同步间隔 |
| `MAIL_MAX_MESSAGES_PER_SYNC` | `50` | 单次同步最多处理的邮件数 |
| `MAIL_MAX_ATTACHMENT_MB` | `10` | 单个附件大小上限 |

更换 `MAIL_CREDENTIAL_KEY` 后，已保存的邮箱密码无法解密，需要在页面重新填写。

## 内置助手

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `ASSISTANT_ENABLED` | `false` | 总开关 |
| `ASSISTANT_BASE_URL` | — | OpenAI 兼容接口的 base URL |
| `ASSISTANT_MODEL` | — | 模型名称 |
| `ASSISTANT_API_KEY` | — | API Key |
| `ASSISTANT_TIMEOUT_MS` | `60000` | 单次请求超时 |
| `ASSISTANT_MAX_STEPS` | `6` | 工具调用循环上限 |

开关、base URL、模型三者任一缺失时，助手自动使用内置规则查询。

## 配置校验

应用启动时会拒绝以下组合，并在日志中说明原因：

- `DATABASE_DRIVER` 不是 `sqlite` / `postgres`；
- `postgres` 模式没有 `DATABASE_URL`；
- `AUTH_MODE` 不是 `local` / `oidc`；
- 启用 OIDC 但缺少 `OIDC_ISSUER` 或 `OIDC_CLIENT_ID`；
- `LOCAL_LOGIN_ENABLED=false` 且 OIDC 关闭（没有任何登录方式）；
- `OCR_ENABLED=true` 但缺少接口地址或密钥；
- `OCR_PURPOSE` 不是允许值；
- 整数 / 布尔变量格式错误。

## 密钥与安全

- `ADMIN_PASSWORD`、`OIDC_CLIENT_SECRET`、`OCR_API_KEY`、`MAIL_CREDENTIAL_KEY`、
  `ASSISTANT_API_KEY` 都属于敏感信息，只放 `.env` 或 Secret 管理，不写入镜像与前端。
- 默认只监听 `127.0.0.1`；对外提供时必须加反向代理与 HTTPS，并把 `COOKIE_SECURE` 设为 `true`。
- `.env` 已在 `.gitignore` 中；提交前用 `git status` 确认没有把密钥带进版本库。
- Docker Compose 通过 `env_file` 注入 `.env`，并在容器内覆盖 `APP_HOST`、数据目录等路径。
