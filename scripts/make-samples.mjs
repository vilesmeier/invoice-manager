#!/usr/bin/env node
/**
 * 生成合成发票 PDF（仅用于演示与自动化测试）。
 *
 * 字体：需要一个「静态」中文 TTF，默认查找 assets/fonts/NotoSansSC-Regular.ttf，
 * 也可用环境变量 SAMPLE_FONT 指定。注意：可变字体（如 NotoSansSC-VF.ttf）
 * 在部分查看器中子集渲染异常，请使用静态字重文件。
 *
 * 下载静态字体（SIL OFL 1.1）：
 *   npm pack @expo-google-fonts/noto-sans-sc
 *   tar -xzf expo-google-fonts-noto-sans-sc-*.tgz
 *   cp package/400Regular/NotoSansSC_400Regular.ttf assets/fonts/NotoSansSC-Regular.ttf
 *
 * 用法：node scripts/make-samples.mjs [输出目录]
 */
import { createHash } from 'node:crypto';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';

const here = dirname(fileURLToPath(import.meta.url));
const outputDir = resolve(process.argv[2] ?? resolve(here, '..', 'samples'));
const candidates = [
  process.env.SAMPLE_FONT,
  resolve(here, '..', 'assets', 'fonts', 'NotoSansSC-Regular.ttf'),
  'C:/Windows/Fonts/NotoSansSC-VF.ttf',
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
].filter(Boolean);
const fontPath = candidates.find((path) => existsSync(path));

if (!fontPath) {
  console.error('找不到中文字体。请设置 SAMPLE_FONT 指向静态 Noto Sans SC TTF。');
  process.exit(1);
}
if (/VF|Variable/i.test(fontPath)) {
  console.warn(
    `警告：${fontPath} 看起来是可变字体，子集渲染在部分查看器中可能缺字；建议改用静态字重。`,
  );
}

mkdirSync(outputDir, { recursive: true });

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const INK = '#1f1d1a';
const MUTED = '#6f6a62';
const LINE = '#c9c3b8';
const RED = '#b3342a';

const files = [];

function newDoc(title) {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    info: {
      Title: title,
      Author: 'invoice-ledger',
      Producer: 'invoice-ledger synthetic sample generator',
      CreationDate: new Date('2025-05-01T00:00:00Z'),
      ModDate: new Date('2025-05-01T00:00:00Z'),
    },
  });
  doc.registerFont('cn', fontPath);
  doc.font('cn').fillColor(INK);
  doc.rect(30, 30, PAGE_W - 60, PAGE_H - 60).strokeColor(LINE).lineWidth(1).stroke();
  return doc;
}

function draw(doc, text, x, y, size = 10, color = INK) {
  if (!text) return;
  doc.font('cn').fontSize(size).fillColor(color);
  doc.text(String(text), x, y, { lineBreak: false });
}

function tableHeader(doc, y) {
  const columns = [
    ['项目名称', 45],
    ['规格型号', 240],
    ['单位', 305],
    ['数量', 345],
    ['单价', 385],
    ['金额', 435],
    ['税率/征收率', 490],
    ['税额', 540],
  ];
  for (const [label, x] of columns) draw(doc, label, x, y, 8, MUTED);
}

function tableRow(doc, cells, y) {
  const columns = [45, 240, 305, 345, 385, 435, 490, 540];
  cells.forEach((cell, index) => draw(doc, cell, columns[index], y, 9));
}

function save(doc, name, expectation) {
  return new Promise((resolvePromise) => {
    const target = resolve(outputDir, name);
    const stream = createWriteStream(target);
    doc.pipe(stream);
    doc.end();
    stream.on('finish', () => {
      const bytes = readFileSync(target);
      files.push({
        file: name,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
        ...expectation,
      });
      console.log(`生成 ${name} (${bytes.length} 字节)`);
      resolvePromise();
    });
  });
}

function digitalNormal(doc, { number, date, seller, sellerTax, title, remark }) {
  draw(doc, title, 195, 55, 17);
  draw(doc, '发票号码：' + number, 330, 95, 10);
  draw(doc, '开票日期：' + date, 330, 115, 10);
  draw(doc, '购买方信息', 45, 150, 9, MUTED);
  draw(doc, '名称：北京云杉科技有限公司', 55, 168, 10);
  draw(doc, '统一社会信用代码/纳税人识别号：91110108MA01ABCD5X', 55, 184, 9);
  draw(doc, '销售方信息', 45, 212, 9, MUTED);
  draw(doc, '名称：' + seller, 55, 230, 10);
  draw(doc, '统一社会信用代码/纳税人识别号：' + sellerTax, 55, 246, 9);
  tableHeader(doc, 285);
  tableRow(doc, ['*餐饮服务*餐费', '无', '次', '2', '30.00', '60.00', '6%', '3.60'], 305);
  tableRow(doc, ['*餐饮服务*饮料', '无', '瓶', '4', '10.00', '40.00', '6%', '2.40'], 325);
  draw(doc, '合计', 380, 350, 10);
  draw(doc, '100.00', 435, 350, 10);
  draw(doc, '6.00', 540, 350, 10);
  draw(doc, '价税合计（大写）壹佰零陆元整', 45, 375, 10);
  draw(doc, '（小写）¥106.00', 330, 375, 10);
  draw(doc, '备注：' + remark, 45, 400, 9, MUTED);
  draw(doc, '开票人：张三', 45, 420, 10, MUTED);
}

function vatElectronic(doc, { code, number, date, seller, sellerTax, remark }) {
  draw(doc, '增值税电子普通发票', 195, 55, 17);
  draw(doc, '发票代码：' + code, 330, 95, 10);
  draw(doc, '发票号码：' + number, 330, 113, 10);
  draw(doc, '开票日期：' + date, 330, 131, 10);
  draw(doc, '购买方信息', 45, 165, 9, MUTED);
  draw(doc, '名称：北京云杉科技有限公司', 55, 183, 10);
  draw(doc, '统一社会信用代码/纳税人识别号：91110108MA01ABCD5X', 55, 199, 9);
  draw(doc, '销售方信息', 45, 227, 9, MUTED);
  draw(doc, '名称：' + seller, 55, 245, 10);
  draw(doc, '统一社会信用代码/纳税人识别号：' + sellerTax, 55, 261, 9);
  tableHeader(doc, 300);
  tableRow(doc, ['*住宿服务*住宿费', '标间', '间夜', '1', '300.00', '300.00', '6%', '18.00'], 320);
  draw(doc, '合计', 380, 345, 10);
  draw(doc, '300.00', 435, 345, 10);
  draw(doc, '18.00', 540, 345, 10);
  draw(doc, '价税合计（大写）叁佰壹拾捌元整', 45, 370, 10);
  draw(doc, '（小写）¥318.00', 330, 370, 10);
  draw(doc, '备注：' + remark, 45, 395, 9, MUTED);
  draw(doc, '开票人：李四', 45, 415, 10, MUTED);
}

function digitalRed(doc, { number, date, seller, sellerTax, remark }) {
  draw(doc, '电子发票（增值税专用发票）', 150, 55, 17);
  draw(doc, '红字发票', 500, 57, 11, RED);
  draw(doc, '发票号码：' + number, 330, 95, 10);
  draw(doc, '开票日期：' + date, 330, 115, 10);
  draw(doc, '购买方信息', 45, 150, 9, MUTED);
  draw(doc, '名称：北京云杉科技有限公司', 55, 168, 10);
  draw(doc, '统一社会信用代码/纳税人识别号：91110108MA01ABCD5X', 55, 184, 9);
  draw(doc, '销售方信息', 45, 212, 9, MUTED);
  draw(doc, '名称：' + seller, 55, 230, 10);
  draw(doc, '统一社会信用代码/纳税人识别号：' + sellerTax, 55, 246, 9);
  tableHeader(doc, 285);
  tableRow(doc, ['*餐饮服务*餐费冲红', '无', '次', '1', '-100.00', '-100.00', '13%', '-13.00'], 305);
  draw(doc, '合计', 380, 330, 10);
  draw(doc, '-100.00', 435, 330, 10);
  draw(doc, '-13.00', 540, 330, 10);
  draw(doc, '价税合计（大写）负壹佰壹拾叁元整', 45, 355, 10);
  draw(doc, '（小写）-113.00', 330, 355, 10);
  draw(doc, '备注：' + remark, 45, 380, 9, MUTED);
  draw(doc, '开票人：王五', 45, 400, 10, MUTED);
}

function scannedLike(doc) {
  doc.rect(40, 40, PAGE_W - 80, PAGE_H - 90).fill('#f0efec');
  doc.fillColor('#b0aea8');
  for (const offset of [0, 28, 56, 84, 112, 140]) {
    doc.rect(70, 120 + offset, 360 - offset, 10).fill('#b0aea8');
  }
  doc.rect(70, 320, 120, 70).strokeColor(RED).lineWidth(2).stroke();
}

async function write(name, expectation, build) {
  const doc = newDoc(expectation.kind);
  build(doc);
  await save(doc, name, expectation);
}

const cateringSeller = '上海青柚餐饮管理有限公司';
const cateringSellerTax = '91310115MA1K9XYZ7Q';

await write(
  'digital-normal-catering.pdf',
  {
    kind: '数电普票',
    invoiceType: 'digital_normal',
    invoiceNumber: '25312000000012345678',
    issueDate: '2025-03-18',
    totalYuan: '106.00',
    sellerName: cateringSeller,
    hasTextLayer: true,
  },
  (doc) =>
    digitalNormal(doc, {
      number: '25312000000012345678',
      date: '2025年03月18日',
      seller: cateringSeller,
      sellerTax: cateringSellerTax,
      title: '电子发票（普通发票）',
      remark: '团队午餐',
    }),
);

await write(
  'digital-normal-leading-zero.pdf',
  {
    kind: '数电普票（前导零票号）',
    invoiceType: 'digital_normal',
    invoiceNumber: '00123456789012345678',
    issueDate: '2025-03-18',
    totalYuan: '106.00',
    sellerName: cateringSeller,
    hasTextLayer: true,
  },
  (doc) =>
    digitalNormal(doc, {
      number: '00123456789012345678',
      date: '2025年03月18日',
      seller: cateringSeller,
      sellerTax: cateringSellerTax,
      title: '电子发票（普通发票）',
      remark: '前导零票号样本',
    }),
);
await write(
  'digital-normal-catering-reissued.pdf',
  {
    kind: '数电普票（同号重开）',
    invoiceType: 'digital_normal',
    invoiceNumber: '25312000000012345678',
    issueDate: '2025-03-18',
    totalYuan: '106.00',
    sellerName: cateringSeller,
    hasTextLayer: true,
  },
  (doc) =>
    digitalNormal(doc, {
      number: '25312000000012345678',
      date: '2025年03月18日',
      seller: cateringSeller,
      sellerTax: cateringSellerTax,
      title: '电子发票（普通发票）',
      remark: '同号重开件（用于查重测试）',
    }),
);

await write(
  'digital-normal-catering-reissued2.pdf',
  {
    kind: '数电普票（同号第三份）',
    invoiceType: 'digital_normal',
    invoiceNumber: '25312000000012345678',
    issueDate: '2025-03-18',
    totalYuan: '106.00',
    sellerName: cateringSeller,
    hasTextLayer: true,
  },
  (doc) =>
    digitalNormal(doc, {
      number: '25312000000012345678',
      date: '2025年03月18日',
      seller: cateringSeller,
      sellerTax: cateringSellerTax,
      title: '电子发票（普通发票）',
      remark: '同号第三份（用于并发查重测试）',
    }),
);

await write(
  'duplicate-race-a.pdf',
  {
    kind: '数电普票（并发查重 A）',
    invoiceType: 'digital_normal',
    invoiceNumber: '25312000000077778888',
    issueDate: '2025-04-02',
    totalYuan: '106.00',
    sellerName: '北京同号测试服务中心',
    hasTextLayer: true,
  },
  (doc) =>
    digitalNormal(doc, {
      number: '25312000000077778888',
      date: '2025年04月02日',
      seller: '北京同号测试服务中心',
      sellerTax: '91110105MA00RACE1X',
      title: '电子发票（普通发票）',
      remark: '并发查重 A',
    }),
);

await write(
  'duplicate-race-b.pdf',
  {
    kind: '数电普票（并发查重 B）',
    invoiceType: 'digital_normal',
    invoiceNumber: '25312000000077778888',
    issueDate: '2025-04-02',
    totalYuan: '106.00',
    sellerName: '北京同号测试服务中心',
    hasTextLayer: true,
  },
  (doc) =>
    digitalNormal(doc, {
      number: '25312000000077778888',
      date: '2025年04月02日',
      seller: '北京同号测试服务中心',
      sellerTax: '91110105MA00RACE1X',
      title: '电子发票（普通发票）',
      remark: '并发查重 B',
    }),
);

await write(
  'vat-electronic-normal-hotel.pdf',
  {
    kind: '增值税电子普通发票',
    invoiceType: 'vat_electronic_normal',
    invoiceCode: '044001900111',
    invoiceNumber: '12345678',
    issueDate: '2025-02-10',
    totalYuan: '318.00',
    sellerName: '杭州西子酒店有限公司',
    hasTextLayer: true,
  },
  (doc) =>
    vatElectronic(doc, {
      code: '044001900111',
      number: '12345678',
      date: '2025年02月10日',
      seller: '杭州西子酒店有限公司',
      sellerTax: '91330100MA2ABCDE1F',
      remark: '出差住宿',
    }),
);

await write(
  'digital-special-red.pdf',
  {
    kind: '红字数电专票',
    invoiceType: 'digital_special',
    invoiceNumber: '25312000000099998888',
    issueDate: '2025-03-20',
    totalYuan: '-113.00',
    sellerName: cateringSeller,
    isRed: true,
    hasTextLayer: true,
  },
  (doc) =>
    digitalRed(doc, {
      number: '25312000000099998888',
      date: '2025年03月20日',
      seller: cateringSeller,
      sellerTax: cateringSellerTax,
      remark: '餐费冲红',
    }),
);

await write(
  'scanned-no-text.pdf',
  { kind: '扫描件（无文字层）', hasTextLayer: false },
  (doc) => scannedLike(doc),
);

// 与 digital-normal-catering.pdf 字节完全一致的改名副本，用于 SHA-256 查重测试
copyFileSync(
  resolve(outputDir, 'digital-normal-catering.pdf'),
  resolve(outputDir, 'digital-normal-catering-copy.pdf'),
);
files.push({
  file: 'digital-normal-catering-copy.pdf',
  sha256: files[0].sha256,
  size: files[0].size,
  kind: '数电普票（相同文件改名）',
  invoiceNumber: '25312000000012345678',
  hasTextLayer: true,
  identicalTo: 'digital-normal-catering.pdf',
});
console.log('生成 digital-normal-catering-copy.pdf（字节相同）');

writeFileSync(
  resolve(outputDir, 'manifest.json'),
  `${JSON.stringify(
    {
      generatedBy: 'scripts/make-samples.mjs',
      note: '合成票据仅用于演示与测试，非真实发票；内嵌 Noto Sans SC 子集（SIL OFL 1.1）。',
      files,
    },
    null,
    2,
  )}\n`,
);
console.log(`样本清单：${resolve(outputDir, 'manifest.json')}`);
