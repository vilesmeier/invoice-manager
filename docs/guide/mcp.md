# MCP Server（只读）

`mcp-server/` 提供一个 stdio 桥接，让 Claude Desktop 等 MCP 客户端以**只读**方式查询票夹：
搜索发票、查看详情、解释疑似重复、读取项目汇总与待到账。桥接本身不直接连数据库，
而是用 Bearer 凭据调用主应用的 `/api/mcp` 接口，因此权限与业务规则和页面完全一致。

```text
MCP 客户端
  └─ stdio ── mcp-server/server.mjs
                └─ HTTP + Bearer Token ── 票夹应用 /api/mcp（只读）
```

## 启用条件

- 已启动票夹应用，并能从运行 MCP 客户端的机器访问 `INVOICE_MCP_URL`；
- 有一个工作空间管理员账号，用于创建只读凭据；
- 已安装 Node.js ≥ 24（用于运行 `mcp-server/server.mjs`）。

## 1. 创建只读凭据

1. 使用**工作空间管理员**登录；
2. 进入「设置 → MCP 只读凭据」；
3. 点击「创建凭据」，填写一个用于区分调用方的名称；
4. 复制生成的令牌——**明文只显示一次**，关闭后无法再次查看。

凭据绑定当前工作空间与只读 scope，默认 90 天过期。列表中可以看到前缀、创建时间、
过期时间与最近使用时间；点击「撤销」后立即失效。

## 2. 安装桥接

```bash
cd mcp-server
npm install --ignore-scripts
```

`mcp-server/` 是一个独立的小包，只依赖 `@modelcontextprotocol/sdk` 与 `zod`，不会安装主应用依赖。

## 3. 配置 MCP 客户端

以 Claude Desktop 为例，在 MCP 配置中加入：

```json
{
  "mcpServers": {
    "invoice-ledger": {
      "command": "node",
      "args": ["/absolute/path/to/invoice-manager/mcp-server/server.mjs"],
      "env": {
        "INVOICE_MCP_URL": "http://127.0.0.1:8080",
        "INVOICE_MCP_TOKEN": "inv_..."
      }
    }
  }
}
```

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `INVOICE_MCP_URL` | `http://127.0.0.1:8080` | 票夹应用地址；反向代理后填对外地址 |
| `INVOICE_MCP_TOKEN` | — | 上一步创建的只读凭据；缺失时桥接直接退出 |

修改配置后重启 MCP 客户端，客户端会列出五个只读工具。

## 4. 验证

1. 直接启动桥接，确认没有因缺少令牌退出：

   ```bash
   INVOICE_MCP_URL=http://127.0.0.1:8080 \
   INVOICE_MCP_TOKEN=inv_... \
   node mcp-server/server.mjs
   ```

2. 在 MCP 客户端中刷新，应看到 `search_invoices`、`get_invoice`、`find_duplicates`、
   `project_summary`、`pending_arrivals` 五个工具。
3. 依次调用 `search_invoices`（不带参数）与 `pending_arrivals`，返回当前工作空间的数据；
   返回结果中的链接应能在浏览器打开。
4. 在「设置 → MCP 只读凭据」撤销该凭据，再次调用应返回 `401`。
5. 用另一个工作空间的发票 ID 调用 `get_invoice`，应返回 `404`。

## 工具

| 工具 | 参数 | 返回 |
| --- | --- | --- |
| `search_invoices` | `q`、`projectId`、`recognitionStatus`、`reimbursementStatus`、`issueDateFrom`、`issueDateTo`、`page`、`pageSize` | 发票列表与分页信息 |
| `get_invoice` | `invoiceId` | 票面字段、明细行、报销与到账状态、票夹链接 |
| `find_duplicates` | `invoiceId` | 疑似重复的发票与解释 |
| `project_summary` | `projectId` | 已确认张数、票面合计、已登记报销、待到账、实际到账 |
| `pending_arrivals` | `projectId`（可选） | 已登记报销但尚未到账的发票与汇总 |

说明：

- 状态参数用逗号分隔，例如 `needs_review,confirmed`；
- 识别状态：`pending`、`recognizing`、`needs_review`、`confirmed`、`failed`；
- 报销状态：`unreimbursed`、`reimbursed`、`received`；
- `pageSize` 最大 100，默认 20；
- 所有结果都带可在票夹打开的链接（`APP_BASE_URL` + hash 路由）。

## 权限与安全

- **只读**：桥接没有写入工具，凭据 scope 只有 `read`；所有写操作仍需在页面完成。
- **工作空间隔离**：凭据绑定一个工作空间，服务端每次调用都校验；跨空间返回 `404`。
- **有效期与撤销**：默认 90 天过期，管理员可随时撤销；过期或撤销后调用返回 `401`。
- **令牌保管**：令牌等同密码，只放在 MCP 客户端的环境变量中，不要提交到版本库或聊天记录。
- **传输**：默认只连本机回环地址；如果票夹通过反向代理对外提供，请使用 HTTPS。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| 桥接启动即退出 | 未设置 `INVOICE_MCP_TOKEN`；重新创建凭据并写入客户端配置 |
| 调用返回 `401` | 凭据已撤销或过期；在设置中创建新凭据 |
| 调用返回 `404` | 对象不在凭据绑定的工作空间，或 ID 不存在 |
| 连不上应用 | 检查 `INVOICE_MCP_URL`、应用是否启动、反向代理是否可达 |
| 客户端看不到工具 | 确认配置的是 `server.mjs` 绝对路径，并重启客户端 |

远程 Streamable HTTP、写入类工具与多工作空间凭据属于后续扩展。
