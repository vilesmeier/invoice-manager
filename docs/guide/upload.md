# 手动上传

票夹的入库方式有两种：在页面手动上传 PDF，或由[邮箱导入](mail-import.md)自动拉取附件。
两者共用同一套校验、原件存储、识别队列与查重规则。

## 支持的文件与限制

| 项目 | 说明 |
| --- | --- |
| 文件格式 | 只接受 PDF；OFD、图片、压缩包不支持 |
| 票据类型 | 中国数电发票、增值税电子普通发票、增值税电子专用发票 |
| 单文件大小 | 默认 10 MB（`MAX_UPLOAD_MB`） |
| 单文件页数 | 默认 5 页（`MAX_PDF_PAGES`） |
| 单次数量 | 默认 20 个（`MAX_UPLOAD_FILES`） |
| 扫描件 | 需要启用 [DeepSeek OCR](ocr.md)，否则进入「识别失败」，可手工录入 |

限制可以在[配置参考](../configuration.md)中调整。金额在数据库中以**整数分**保存，红字发票保留负号；
票号按字符串保存，20 位票号和前导零不会丢失。

## 上传步骤

1. 进入「台账」页面。
2. 把 PDF 拖进上传区，或点击选择文件；支持一次选择多个。
3. 等待每个文件的处理结果显示。

| 结果 | 含义 |
| --- | --- |
| 已收件 | 文件校验通过，进入识别队列 |
| 重复文件 | 当前工作空间已存在相同 SHA-256 的 PDF，未重复入库 |
| 已拒绝 | 格式、大小、页数或数量超出限制 |

- 文件先写入独立原件目录（默认 `./data/files`），数据库只保存相对路径、原始文件名、
  大小与 SHA-256；数据库与原件必须配套备份。
- 同一工作空间内相同内容的 PDF 只能入库一次，这是按文件内容拦截重复的第一道防线。
  票号级查重发生在[人工核对](review.md)确认时。
- 被拒绝的条目不会留下半份数据。
- 从邮箱导入的发票，来源显示为「邮箱」；手动上传的发票来源为「手动」。

![台账列表](../assets/screenshots/02-inbox.png)

## 用合成票据试跑

仓库的 `samples/` 目录全部是脚本生成的**合成票据，不是真实发票**，适合体验和测试。
可以直接上传这些文件：

| 文件 | 场景 |
| --- | --- |
| `samples/digital-normal-catering.pdf` | 数电普票，价税合计 106.00，20 位票号 |
| `samples/vat-electronic-normal-hotel.pdf` | 增值税电子普通发票，价税合计 318.00，带发票代码 |
| `samples/digital-special-red.pdf` | 红字专票，价税合计 -113.00，验证负数 |
| `samples/digital-normal-catering-copy.pdf` | 与第一份字节完全相同，用于验证 SHA-256 查重 |
| `samples/scanned-no-text.pdf` | 无文字层扫描件，用于验证「识别失败 / 手工录入」 |
| `samples/scanned-catering.pdf` | 扫描件，用于验证 OCR 与字段来源 |

样本可以重新生成：

```bash
npm run samples          # 文本层样本
npm run samples:scanned  # 扫描件样本（依赖 pdfjs-dist 与 @napi-rs/canvas）
```

生成字体说明与完整清单见 [`samples/README.md`](https://github.com/vilesmeier/invoice-manager/blob/master/samples/README.md)。

推荐第一次的体验顺序：

1. 上传 `digital-normal-catering.pdf`、`vat-electronic-normal-hotel.pdf` 与 `digital-special-red.pdf`；
2. 在「台账」中确认三张票进入「待核对」；
3. 依次核对并确认；
4. 再上传 `digital-normal-catering-copy.pdf`，观察「重复文件」；
5. 继续[项目归类](projects.md)或[报销批次](reimbursement-batches.md)。

## 权限

- 工作空间管理员与成员都可以上传。
- 上传、列表、预览与下载都在后端按 `workspace_id` 校验，跨工作空间访问返回 `404`。
- 删除发票仅限管理员，且加入报销批次的发票不能直接删除，详见[人工核对](review.md)。

## 下一步

上传完成后进入[识别与重新识别](recognition.md)，识别结果需要在[人工核对](review.md)中确认。
