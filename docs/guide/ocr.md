# DeepSeek OCR

票面识别优先读取 PDF 的文字层。扫描件、图片型 PDF 或文字层缺字段时，可以选择把 PDF 发送到
[DeepSeek OCR API](https://api-docs.deepseek.com/api/ocr/)（`/v1/tools/ocr`）补齐字段。
OCR **默认关闭**，启用后上传或邮箱导入的 PDF 会发送到配置的接口。

## 启用条件

- `OCR_ENABLED=true`，并在 `.env` 中配置 `OCR_API_KEY`（或 `DEEPSEEK_API_KEY`）；
- `OCR_API_URL` 可访问，默认是 DeepSeek 官方接口；
- 修改配置后重启应用，启动时会校验地址与密钥。

## 何时调用 OCR

每次识别先读文字层。满足以下任一条件且 `OCR_ENABLED=true` 时调用 OCR：

- PDF 没有文字层，或文字层字符数少于 `RECOGNITION_MIN_TEXT_CHARS`（默认 30）；
- 缺少**票号**、**开票日期**或**价税合计**；
- 文字层明显不完整（例如只有页眉页码）。

调用按页进行，接口返回文本与版面 token；票夹只用它补齐票面字段，不保存 OCR 全文。
识别流程见[识别与重新识别](recognition.md)。

## 配置

```ini
OCR_ENABLED=true
OCR_API_URL=https://api.deepseek.com/v1/tools/ocr
OCR_API_KEY=请替换为 DeepSeek API Key
# 也可使用 DEEPSEEK_API_KEY
OCR_PURPOSE=text_recognition          # 或 rich_layout_recognition
OCR_TIMEOUT_MS=180000
```

| 变量 | 说明 |
| --- | --- |
| `OCR_ENABLED` | 总开关，默认 `false` |
| `OCR_API_URL` | OCR 接口地址，默认 DeepSeek 官方接口 |
| `OCR_API_KEY` | API Key；留空时回退读取 `DEEPSEEK_API_KEY` |
| `OCR_PURPOSE` | `text_recognition`（默认）或 `rich_layout_recognition` |
| `OCR_TIMEOUT_MS` | 单次请求超时，默认 180 秒 |

启动时校验：`OCR_ENABLED=true` 但缺少接口地址或密钥时应用拒绝启动。配置修改后重启生效。
不需要部署本地 OCR 服务、语言包或额外容器，一个应用容器即可运行。

## 调用方式与限制

- 请求：`multipart/form-data`，字段 `file` 与 `purpose`，认证使用 `Authorization: Bearer <API Key>`。
- 官方接口支持 PDF / Word / PowerPoint / 常见图片，单文件上限 100 MiB、1000 页。
- 本应用上传侧仍受 `MAX_UPLOAD_MB`、`MAX_PDF_PAGES` 限制，实际不会超出上传限制。
- 任一页返回 `finish_reason=length` 视为输出截断，整次 OCR 失败，避免用不完整文本自动补字段。

## 识别结果

- OCR 补齐的字段来源标记为 `ocr`，与文字层来源 `text_layer` 区分；
- OCR 值与文字层值不一致时进入 `field_conflicts`，核对页显示「识别值存在冲突」，需要人工选择；
- 人工确认过的字段记入 `manual_fields`，重新识别时保留，不会被 OCR 覆盖；
- 核心字段（票号、日期、金额、购销方）通常可靠，**明细行表格的列切分能力有限**，以人工核对为准。

## 验证方式

1. 配置并重启应用，上传 `samples/scanned-catering.pdf`；
2. 发票应进入「待核对」，详情页字段来源出现 `ocr`；
3. 上传 `samples/scanned-red.pdf`，确认 OCR 能识别负数 `-113.00`；
4. 上传 `samples/scanned-no-text.pdf`，应进入「识别失败」而不是停在「识别中」；
5. 如果 OCR 值与文字层冲突，核对页应显示冲突候选；
6. 关闭 `OCR_ENABLED` 后重试扫描件，应稳定进入「识别失败」，可手工录入。

## 失败处理

| 情况 | 结果 |
| --- | --- |
| API 超时 | 进入「识别失败」，原因写入识别记录，可重试 |
| API 不可用 / 鉴权失败 / 额度不足 | 同上；检查网络、密钥与账户余额 |
| 输出被截断（`finish_reason=length`） | 整次失败，可重试或手工录入 |
| 没有可用文本 | 识别失败，可手工录入 |

失败不会停留在「识别中」。重新识别是幂等的；多次失败时直接手工录入并确认即可。
更多排查见[故障排查](../troubleshooting.md)。

识别失败不会停留在「识别中」；下面两张截图来自 OCR 关闭的验收实例，展示扫描件识别失败后的手工补录入口：

![台账识别失败筛选：扫描件仍可打开](../assets/ui-redesign/ocr-failed-ledger-1440.png)

![识别失败详情：缺失字段标记与手工补录入口](../assets/ui-redesign/ocr-failed-detail-1440.png)

启用 OCR 后，核对页字段旁会显示「DeepSeek OCR」来源；OCR 与文字层冲突时，候选值会直接出现在字段下方。

## 隐私与合规

!!! warning "PDF 会离开你的服务器"

    启用 OCR 后，上传或邮箱导入的 PDF 会发送到 `OCR_API_URL` 指向的第三方接口。
    请确认票据内容与合规要求允许这样做；不需要扫描件识别时保持 `OCR_ENABLED=false`。

- 只有部署管理员能通过环境变量开启或关闭 OCR，应用内没有修改密钥的入口。
- 密钥只放在 `.env` 或环境变量中，不要提交到版本库、镜像或前端。
- 关闭 OCR 时，扫描件进入「识别失败」，账本其他功能不受影响。

## 成本与边界

- OCR 按服务商计费规则计费，上传前请评估扫描件数量。
- 单个 PDF 默认最多 5 页、10 MB；超出限制的文件在上传阶段就会被拒绝。
- OCR 只补齐票面字段，不做审批、查重或记账决策；确认并入账仍由人工完成。
