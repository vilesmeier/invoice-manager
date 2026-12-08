# 合成票据样本

`samples/` 中的 PDF 全部由脚本生成，**不是真实发票**，仅用于演示与自动化测试。

生成方式：

```bash
npm run samples
# 或指定字体（必须是静态 TTF，勿用可变字体）
SAMPLE_FONT=/path/to/NotoSansSC-Regular.ttf node scripts/make-samples.mjs
```

生成脚本默认读取 `assets/fonts/NotoSansSC-Regular.ttf`（不随仓库分发）。获取方式：

```bash
npm pack @expo-google-fonts/noto-sans-sc
tar -xzf expo-google-fonts-noto-sans-sc-*.tgz
mkdir -p assets/fonts
cp package/400Regular/NotoSansSC_400Regular.ttf assets/fonts/NotoSansSC-Regular.ttf
```

为什么不用系统自带的 `NotoSansSC-VF.ttf`：可变字体在部分 PDF 查看器中子集渲染会缺字
（文字层与复制粘贴仍然正常），因此样本统一使用静态字重。Noto Sans SC 以
SIL Open Font License 1.1 发布，详见根目录 [NOTICE.md](../NOTICE.md)。

生成的 PDF 内嵌该字体的子集，单份约 20 KB。

## 样本清单

| 文件 | 票种 | 关键内容 |
| --- | --- | --- |
| `digital-normal-catering.pdf` | 数电发票（普通发票） | 20 位票号 `25312000000012345678`，价税合计 106.00，2 行明细 |
| `digital-normal-catering-reissued.pdf` | 同上（同号重开） | 票号相同、文件字节不同，用于「同票换文件」查重 |
| `digital-normal-catering-reissued2.pdf` | 同上（同号第三份） | 用于并发确认测试 |
| `digital-normal-catering-copy.pdf` | 同上（改名副本） | 与第一份**字节完全相同**，用于 SHA-256 查重 |
| `vat-electronic-normal-hotel.pdf` | 增值税电子普通发票 | 发票代码 `044001900111` + 号码 `12345678`，价税合计 318.00 |
| `digital-special-red.pdf` | 红字数电专票 | 价税合计 -113.00，验证负数 |
| `duplicate-race-a.pdf` / `duplicate-race-b.pdf` | 数电普通发票 | 同票号 `25312000000077778888`、不同字节，用于并发确认 |
| `scanned-no-text.pdf` | 扫描件样式 | 无文字层、无图像对象，触发「识别失败 / 手工录入」路径 |
| `scanned-catering.pdf` | 扫描件（数电普票） | 由文本件渲染为图片再嵌入 PDF，用于 OCR 解析 |
| `scanned-catering-v2.pdf` | 扫描件（同票第二份） | 与上一份字节不同、票号相同，用于 OCR 场景的查重 |
| `scanned-catering-copy.pdf` | 扫描件改名副本 | 与 `scanned-catering.pdf` 字节相同，用于 SHA-256 查重 |
| `scanned-red.pdf` | 扫描件（红字负数） | OCR 需识别出 `-113.00` |
| `scanned-leading-zero.pdf` | 扫描件（前导零票号） | OCR 需保留 `00123456789012345678` |
| `digital-normal-leading-zero.pdf` | 数电普票（前导零） | 文字层版本的前导零样本 |
| `manifest.json` | — | 文本样本的 SHA-256、期望字段与金额 |

扫描件样本由 `npm run samples:scanned` 生成（依赖 pdfjs-dist、@napi-rs/canvas 与 pdfkit）。

## 期望字段（自动化测试使用）

`tests/unit.test.ts` 与 `tests/api.test.ts` 会直接读取这些样本，断言票号、日期、金额、购销双方与明细行。
修改样本后请同步更新 `scripts/make-samples.mjs` 中的期望值并重新运行测试。
