import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import {
  centsToYuan,
  formatCents,
  parseMoneyToCents,
} from '../src/domain/money.ts';
import {
  checkInvoiceNumber,
  computeDedupKey,
  normalizeInvoiceNumber,
} from '../src/domain/invoice-number.ts';
import { applyReimbursementTransition } from '../src/domain/reimbursement.ts';
import { extractPdfText } from '../src/pdf/text.ts';
import { parseInvoiceText } from '../src/pdf/fields.ts';

describe('金额解析（整数分）', () => {
  test('常见票面金额', () => {
    assert.equal(parseMoneyToCents('¥1,234.56'), 123456);
    assert.equal(parseMoneyToCents('￥1234.56'), 123456);
    assert.equal(parseMoneyToCents('113'), 11300);
    assert.equal(parseMoneyToCents('0.00'), 0);
    assert.equal(parseMoneyToCents(''), null);
    assert.equal(parseMoneyToCents('abc'), null);
  });

  test('红字负数与括号负数', () => {
    assert.equal(parseMoneyToCents('-113.00'), -11300);
    assert.equal(parseMoneyToCents('(113.00)'), -11300);
  });

  test('超过两位小数四舍五入', () => {
    assert.equal(parseMoneyToCents('1.005'), 101);
    assert.equal(parseMoneyToCents('1.004'), 100);
  });

  test('输出格式', () => {
    assert.equal(centsToYuan(123456), '1234.56');
    assert.equal(centsToYuan(-11300), '-113.00');
    assert.equal(formatCents(123456789), '1,234,567.89');
    assert.equal(formatCents(-100), '-1.00');
  });
});

describe('票号规范化与查重键', () => {
  test('保留前导零并按字符串处理', () => {
    assert.equal(normalizeInvoiceNumber(' 0012345678 '), '0012345678');
    assert.equal(normalizeInvoiceNumber('２５３１２０００００００１２３４５６７８'), '25312000000012345678');
    assert.equal(normalizeInvoiceNumber(null), '');
  });

  test('数电票使用 20 位票号', () => {
    assert.equal(
      computeDedupKey({ invoiceType: 'digital_normal', invoiceNumber: '25312000000012345678' }),
      'DT:25312000000012345678',
    );
  });

  test('增值税电子发票使用代码 + 号码', () => {
    assert.equal(
      computeDedupKey({
        invoiceType: 'vat_electronic_normal',
        invoiceCode: '044001900111',
        invoiceNumber: '12345678',
      }),
      'VAT:044001900111-12345678',
    );
  });

  test('票号缺失时无法生成查重键', () => {
    assert.equal(computeDedupKey({ invoiceType: 'digital_normal', invoiceNumber: '' }), null);
    assert.equal(computeDedupKey({ invoiceType: 'digital_normal' }), null);
  });

  test('票号格式校验', () => {
    assert.equal(checkInvoiceNumber('12345678').ok, true);
    assert.equal(checkInvoiceNumber('00123456').ok, true);
    assert.equal(checkInvoiceNumber('1234').ok, false);
    assert.equal(checkInvoiceNumber('').ok, false);
  });
});

describe('报销状态机', () => {
  const empty = {
    status: 'unreimbursed' as const,
    reimbursedAmountCents: null,
    reimbursementDate: null,
    arrivalDate: null,
    arrivedAmountCents: null,
  };

  test('未报销 → 已报销：默认取票面金额与今天', () => {
    const next = applyReimbursementTransition(empty, { status: 'reimbursed' }, 10600);
    assert.equal(next.status, 'reimbursed');
    assert.equal(next.reimbursedAmountCents, 10600);
    assert.ok(next.reimbursementDate);
    assert.equal(next.arrivedAmountCents, null);
  });

  test('已报销 → 已到账：默认按报销金额到账', () => {
    const reimbursed = applyReimbursementTransition(
      empty,
      { status: 'reimbursed', reimbursedAmountCents: 10600 },
      10600,
    );
    const received = applyReimbursementTransition(reimbursed, { status: 'received' }, 10600);
    assert.equal(received.status, 'received');
    assert.equal(received.arrivedAmountCents, 10600);
    assert.ok(received.arrivalDate);
  });

  test('不能跳过已报销直接到账', () => {
    assert.throws(() => applyReimbursementTransition(empty, { status: 'received' }, 10600), /先登记报销/);
  });

  test('撤销后清空金额与日期', () => {
    const reimbursed = applyReimbursementTransition(
      empty,
      { status: 'reimbursed', reimbursedAmountCents: 100 },
      100,
    );
    const received = applyReimbursementTransition(
      reimbursed,
      { status: 'received', reimbursedAmountCents: 100, arrivedAmountCents: 90 },
      100,
    );
    const reset = applyReimbursementTransition(received, { status: 'unreimbursed' }, 100);
    assert.deepEqual(reset, empty);
  });
});

describe('合成票据 PDF 文字层解析', () => {
  async function parseSample(name: string) {
    const data = new Uint8Array(readFileSync(resolve('samples', name)));
    const extracted = await extractPdfText(data);
    return { extracted, parsed: parseInvoiceText(extracted.lines, extracted.text) };
  }

  test('数电普票：票号、金额、购销双方、明细', async () => {
    const { parsed } = await parseSample('digital-normal-catering.pdf');
    assert.equal(parsed.invoiceType, 'digital_normal');
    assert.equal(parsed.invoiceNumber, '25312000000012345678');
    assert.equal(parsed.issueDate, '2025-03-18');
    assert.equal(parsed.amountExclTaxCents, 10000);
    assert.equal(parsed.taxCents, 600);
    assert.equal(parsed.totalCents, 10600);
    assert.equal(parsed.sellerName, '上海青柚餐饮管理有限公司');
    assert.equal(parsed.buyerTaxId, '91110108MA01ABCD5X');
    assert.equal(parsed.items.length, 2);
    assert.equal(parsed.items[0]?.name, '*餐饮服务*餐费');
    assert.equal(parsed.items[0]?.amountCents, 6000);
    assert.deepEqual(parsed.missing, []);
  });

  test('增值税电子普通发票：代码 + 号码', async () => {
    const { parsed } = await parseSample('vat-electronic-normal-hotel.pdf');
    assert.equal(parsed.invoiceType, 'vat_electronic_normal');
    assert.equal(parsed.invoiceCode, '044001900111');
    assert.equal(parsed.invoiceNumber, '12345678');
    assert.equal(parsed.totalCents, 31800);
  });

  test('红字发票保留负数', async () => {
    const { parsed } = await parseSample('digital-special-red.pdf');
    assert.equal(parsed.isRed, true);
    assert.equal(parsed.totalCents, -11300);
    assert.equal(parsed.taxCents, -1300);
  });

  test('扫描件没有文字层', async () => {
    const { extracted, parsed } = await parseSample('scanned-no-text.pdf');
    assert.equal(extracted.charCount, 0);
    assert.ok(parsed.missing.includes('invoiceNumber'));
    assert.ok(parsed.missing.includes('totalCents'));
  });
});
