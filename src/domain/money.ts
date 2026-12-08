/**
 * 金额工具：全部以「分」为整数单位存储与计算，避免浮点误差。
 */

const FULL_WIDTH_DIGITS = /[０-９]/g;
const FULL_WIDTH_DOT = /[。．]/g;

export function toHalfWidthDigits(value: string): string {
  return value
    .replace(FULL_WIDTH_DIGITS, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(FULL_WIDTH_DOT, '.');
}

/**
 * 解析票面金额为整数分。
 * 支持：¥1,234.56 / ￥1234.56 / -113.00 / 113 / (113.00) 负数括号写法。
 * 超过两位小数按四舍五入处理。
 */
export function parseMoneyToCents(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  let text = toHalfWidthDigits(String(raw)).trim();
  if (!text) return null;

  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }

  text = text.replace(/[¥￥$,\s\u00a0]/g, '');
  if (!text) return null;

  const match = /^([+-]?)(\d*)(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const [, sign, intPart, fracPart = ''] = match;
  if (!intPart && !fracPart) return null;

  if (sign === '-') negative = true;

  const centsFromFrac = (fracPart + '000').slice(0, 3);
  const firstTwo = Number.parseInt(centsFromFrac.slice(0, 2) || '0', 10);
  const third = Number.parseInt(centsFromFrac.slice(2, 3) || '0', 10);
  const rounded = firstTwo + (third >= 5 ? 1 : 0);

  const intValue = Number.parseInt(intPart || '0', 10);
  if (!Number.isFinite(intValue)) return null;

  const cents = intValue * 100 + rounded;
  return negative ? -cents : cents;
}

/** 分 → "1234.56" */
export function centsToYuan(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '';
  const negative = cents < 0;
  const absolute = Math.abs(Math.trunc(cents));
  const yuan = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, '0');
  return `${negative ? '-' : ''}${yuan}.${fraction}`;
}

/** 分 → 带千分位的展示文本 */
export function formatCents(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '—';
  const negative = cents < 0;
  const absolute = Math.abs(Math.trunc(cents));
  const yuan = Math.floor(absolute / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = String(absolute % 100).padStart(2, '0');
  return `${negative ? '-' : ''}${yuan}.${fraction}`;
}
