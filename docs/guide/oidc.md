# OIDC 单点登录

票夹支持通过标准 OIDC（授权码流程 + PKCE）接入 Keycloak、Authentik、Authing 等统一身份服务。
本地密码登录可以保留作为兜底，也可以在 OIDC 下完全关闭。

!!! important "登录成功 ≠ 有数据权限"

    OIDC 只解决「你是谁」。用户还需要被加入工作空间，才能看到发票、项目与汇总。
    新用户首次登录通常只创建账号，管理员需要在「成员」页按邮箱添加后，用户才能访问数据。

## 启用条件

- IdP 中存在一个 **Web / Confidential** 客户端（需要 client secret）；
- 回调地址登记为 `${APP_BASE_URL}/api/auth/oidc/callback`；
- 允许授权码流程与 PKCE（S256）；
- scope 至少包含 `openid` 与 `email`，默认请求 `openid email profile`；
- `.env` 中配置 `OIDC_ISSUER`、`OIDC_CLIENT_ID`；机密客户端还需要 `OIDC_CLIENT_SECRET`。

## 配置

```ini
# 方式 A：在 local 模式下单独开启 OIDC，密码登录可保留或关闭
AUTH_MODE=local
OIDC_ENABLED=true
LOCAL_LOGIN_ENABLED=false        # 关闭密码登录；需要兜底管理员时设为 true
OIDC_ISSUER=https://sso.example.com/realms/invoice
OIDC_CLIENT_ID=invoice-ledger
OIDC_CLIENT_SECRET=请替换为客户端密钥
OIDC_REDIRECT_URI=https://invoice.example.com/api/auth/oidc/callback
OIDC_SCOPES=openid email profile
OIDC_AUTO_REGISTER=true          # false：未知邮箱直接拒绝登录
OIDC_BOOTSTRAP_ADMIN=true        # 空库时首个登录者成为管理员
OIDC_BUTTON_LABEL=使用统一登录

# 方式 B：兼容旧配置，AUTH_MODE=oidc 默认启用 OIDC、关闭密码登录
# AUTH_MODE=oidc
```

完整变量说明见[配置参考](../configuration.md)。修改后需要重启应用。

| 变量 | 作用 |
| --- | --- |
| `OIDC_ENABLED` | 显式开关；留空时跟随 `AUTH_MODE=oidc` |
| `LOCAL_LOGIN_ENABLED` | OIDC 下是否保留密码登录 |
| `OIDC_AUTO_REGISTER` | 未知邮箱自动建号（仍需授权）或拒绝登录 |
| `OIDC_BOOTSTRAP_ADMIN` | 空库时首个成功登录的统一身份用户成为管理员 |
| `OIDC_REDIRECT_URI` | 默认 `${APP_BASE_URL}/api/auth/oidc/callback` |
| `OIDC_SCOPES` | 默认 `openid email profile` |

## 登录与工作空间授权

| 场景 | 系统行为 |
| --- | --- |
| 空库，首个 OIDC 用户 | `OIDC_BOOTSTRAP_ADMIN=true` 时成为管理员，并加入默认工作空间 |
| 未知邮箱，`OIDC_AUTO_REGISTER=true` | 创建用户，但**不授予工作空间**；页面提示等待授权 |
| 未知邮箱，`OIDC_AUTO_REGISTER=false` | 拒绝登录，返回 `registration_disabled` |
| 邮箱已存在本地账号 | **不按邮箱自动合并**；要求输入本地账号密码确认绑定 |
| 邮箱已绑定其他 `issuer + subject` | 拒绝登录，返回 `identity_conflict`，需管理员处理 |
| 登录成功但未加入工作空间 | 返回 `no_workspace_access` 或空数据 |
| 管理员在「成员」按邮箱添加后 | 用户重新登录即可访问该工作空间 |

绑定页地址形如 `/?bind=<token>`，需要输入本地账号密码完成绑定。绑定成功后，该本地账号即可用统一身份登录。

## 验证

1. 检查 OIDC 发现文档与 PKCE 支持：

   ```bash
   curl http://127.0.0.1:8080/api/auth/oidc/health
   ```

   启用时返回 issuer、授权端点与 `supportsPKCE`；配置错误时返回 `503` 与具体错误。

2. 打开登录页，应看到「使用统一登录」按钮（文案可由 `OIDC_BUTTON_LABEL` 修改）。
3. 完成一次登录：
   - 管理员账号应能进入工作空间；
   - 新账号应看到「账号已创建，等待授权」或类似的空状态。
4. 管理员在「成员」页添加该邮箱，重新登录后应能看到数据。
5. 退出登录，确认本地会话已清除。

## 常见失败

| 错误码 / 现象 | 原因 | 处理 |
| --- | --- | --- |
| `invalid_state` | state 过期、被重放或回调不在同一会话 | 重新从登录页发起；检查浏览器是否拦截 Cookie |
| `callback_failed` | 换码失败、client secret 错误、回调地址不一致 | 核对 IdP 客户端配置与 `APP_BASE_URL` |
| `identity_conflict` | 邮箱已绑定其他身份，或本地账号没有密码 | 由管理员处理绑定关系 |
| `no_workspace_access` | 登录成功但未加入工作空间 | 管理员按邮箱添加成员 |
| `registration_disabled` | 未知邮箱且关闭自动注册 | 管理员预先创建账号或开启自动注册 |
| 登录后立刻回到登录页 | Cookie 未写入或 `COOKIE_SECURE` 与访问协议不一致 | HTTPS 下设 `COOKIE_SECURE=true`；HTTP 下设 `false` |
| `503` 健康检查失败 | issuer 不可达、发现文档或 JWKS 拉取失败 | 检查网络、issuer 地址与证书 |

更多排查见[故障排查](../troubleshooting.md)。

## 安全与限制

- 授权请求校验 `state` 与 `nonce`，使用 PKCE（S256）；`state` 一次性消费，防重放。
- `OIDC_CLIENT_SECRET` 只放在部署环境，不要提交到版本库。
- 对外提供时必须使用 HTTPS，并把 `COOKIE_SECURE` 设为 `true`。
- 当前未实现 IdP 侧的 RP-Initiated Logout：退出只清除票夹本地会话。
- 一个用户可属于多个工作空间，但当前界面按单个工作空间使用。
