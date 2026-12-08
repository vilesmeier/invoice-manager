# NOTICE

本仓库（invoice-ledger / 票夹）代码以 MIT 许可证发布。

## 参考项目

票面字段设计、查重规则（SHA-256 文件级查重、20 位票号查重、同销方 + 同日 + 同金额疑似重复、销方键归一）
与红字负数处理，参考自以下项目，**未复制其源代码**：

- **Invoice-Manager** — <https://github.com/stone16/Invoice-Manager>
  - MIT License, Copyright (c) 2026 stone16

其许可证全文如下：

```
MIT License

Copyright (c) 2026 stone16

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 字体

`samples/` 下的合成票据 PDF 内嵌 **Noto Sans SC** 字体子集：

- Noto Sans SC — SIL Open Font License 1.1，Copyright 2014-2021 Adobe (<https://github.com/notofonts/noto-cjk>)
- 字体仅以子集形式嵌入演示 PDF，随样本一并分发；不单独分发字体文件。

## 第三方依赖

- Express（MIT）、multer（MIT）、pdfjs-dist（Apache-2.0）、pdfkit（MIT，仅用于生成合成样本）。
- 各依赖的许可证随 `node_modules` 中的包一同分发。
