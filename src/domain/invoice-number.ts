import { toHalfWidthDigits } from './money.ts';

export const INVOICE_TYPES = [
  'digital_normal',
  'digital_special',
  'vat_electronic_normal',
  'vat_electronic_special',
  'unknown',
] as const;

export type InvoiceType = (typeof INVOICE_TYPES)[number];

export const INVOICE_TYPE_LABELS: Record<InvoiceType, string> = {
  digital_normal: '数电发票（普通发票）',
  digital_special: '数电发票（增值税专用发票）',
  vat_electronic_normal: '增值税电子普通发票',
  vat_electronic_special: '增值税电子专用发票',
  unknown: '未识别票种',
};

export function isInvoiceType(value: unknown): value is InvoiceType {
  return typeof value === 'string' && (INVOICE_TYPES as readonly string[]).includes(value);
}

export function isDigitalType(type: InvoiceType | null | undefined): boolean {
  return type === 'digital_normal' || type === 'digital_special';
}

/** 仅保留数字与大写字母，用于查重比对；展示仍使用原始字符串。 */
export function normalizeNumberLike(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  return toHalfWidthDigits(String(raw))
    .replace(/[\s\u00a0]/g, '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '');
}

export function normalizeInvoiceNumber(raw: string | null | undefined): string {
  return normalizeNumberLike(raw);
}

export function normalizeInvoiceCode(raw: string | null | undefined): string {
  return normalizeNumberLike(raw);
}

export function normalizeTaxId(raw: string | null | undefined): string {
  return normalizeNumberLike(raw);
}

/**
 * 规范化查重键：
 * - 数电票：20 位票号本身
 * - 增值税电子发票：发票代码 + 发票号码
 * - 其余：有代码用代码+号码，否则仅号码
 * 返回 null 表示票号缺失，无法精确查重。
 */
export function computeDedupKey(input: {
  invoiceType?: InvoiceType | string | null;
  invoiceCode?: string | null;
  invoiceNumber?: string | null;
}): string | null {
  const number = normalizeInvoiceNumber(input.invoiceNumber);
  if (!number) return null;
  const code = normalizeInvoiceCode(input.invoiceCode);
  const type = typeof input.invoiceType === 'string' ? input.invoiceType : '';

  if (number.length === 20) {
    return `DT:${number}`;
  }
  if (code && /^vat_electronic/.test(type)) {
    return `VAT:${code}-${number}`;
  }
  if (code) {
    return `VAT:${code}-${number}`;
  }
  return `NUM:${number}`;
}

export interface InvoiceNumberCheck {
  ok: boolean;
  message?: string;
}

/** 确认入库前的基本校验：票号必须是 8~20 位数字。 */
export function checkInvoiceNumber(value: string | null | undefined): InvoiceNumberCheck {
  const normalized = normalizeInvoiceNumber(value);
  if (!normalized) {
    return { ok: false, message: '发票号码不能为空' };
  }
  if (!/^\d{8,20}$/.test(normalized)) {
    return { ok: false, message: '发票号码应为 8~20 位数字' };
  }
  return { ok: true };
}
