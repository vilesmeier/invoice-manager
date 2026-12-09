import { normalizeInvoiceCode, normalizeInvoiceNumber, normalizeTaxId } from '../domain/invoice-number.ts';
import type { InvoiceType } from '../domain/invoice-number.ts';
import { parseMoneyToCents } from '../domain/money.ts';
import { isValidDate } from '../util/time.ts';
import type { PdfTextFragment, PdfTextLine } from './text.ts';

export interface ParsedItem {
  name: string | null;
  spec: string | null;
  unit: string | null;
  quantityText: string | null;
  unitPriceText: string | null;
  taxRateText: string | null;
  amountCents: number | null;
}

export interface ParsedInvoice {
  invoiceType: InvoiceType;
  invoiceCode: string | null;
  invoiceNumber: string | null;
  issueDate: string | null;
  buyerName: string | null;
  buyerTaxId: string | null;
  sellerName: string | null;
  sellerTaxId: string | null;
  amountExclTaxCents: number | null;
  taxCents: number | null;
  totalCents: number | null;
  remark: string | null;
  issuerName: string | null;
  isRed: boolean;
  items: ParsedItem[];
  extension: Record<string, string>;
  warnings: string[];
  missing: string[];
  conflicts: Record<string, string[]>;
}

const MONEY_CELL = /^-?[\d,]+\.\d{2}$/;
const RATE_CELL = /^\d+(?:\.\d+)?%$|^免税$|^不征税$/;
const NUMERIC_CELL = /^-?\d+(?:\.\d+)?$/;

function stripSpaces(value: string): string {
  return value.replace(/[\s\u00a0]/g, '');
}

function normalizeParens(value: string): string {
  return value.replace(/\(/g, '（').replace(/\)/g, '）');
}

function normalizeDate(year: string, month: string, day: string): string | null {
  const candidate = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return isValidDate(candidate) ? candidate : null;
}

function detectInvoiceType(lines: PdfTextLine[], compactText: string): InvoiceType {
  const head = normalizeParens(stripSpaces(lines.slice(0, 6).map((line) => line.text).join('')));
  const all = normalizeParens(compactText);
  if (/电子发票（增值税专用发票）/.test(head) || /电子发票（增值税专用发票）/.test(all)) {
    return 'digital_special';
  }
  if (/电子发票（普通发票）/.test(head) || /电子发票（普通发票）/.test(all)) {
    return 'digital_normal';
  }
  if (/增值税电子专用发票/.test(head) || /增值税电子专用发票/.test(all)) {
    return 'vat_electronic_special';
  }
  if (/增值税电子普通发票/.test(head) || /增值税电子普通发票/.test(all)) {
    return 'vat_electronic_normal';
  }
  if (/增值税专用发票/.test(head)) return 'digital_special';
  if (/增值税普通发票/.test(head)) return 'digital_normal';
  return 'unknown';
}

function extractBlock(
  lines: PdfTextLine[],
  startIndex: number,
  stopPattern: RegExp,
): PdfTextLine[] {
  const block: PdfTextLine[] = [];
  for (let index = startIndex; index < lines.length; index += 1) {
    const compact = stripSpaces(lines[index]!.text);
    if (index > startIndex && stopPattern.test(compact)) break;
    block.push(lines[index]!);
  }
  return block;
}

interface PartyInfo {
  name: string | null;
  taxId: string | null;
}

const PARTY_NAME = /名称[:：]?([^:：]{2,60}?)(?:统一社会信用代码|纳税人识别号|$)/;
const PARTY_TAX_ID = /(?:统一社会信用代码|纳税人识别号)[^:：]*[:：]?([0-9A-Z]{15,20})/;

function extractParty(block: PdfTextLine[]): PartyInfo {
  let name: string | null = null;
  let taxId: string | null = null;
  for (const line of block) {
    const compact = stripSpaces(line.text);
    if (!name) {
      const match = PARTY_NAME.exec(compact);
      if (match?.[1] && !/^（|^\(/.test(match[1])) name = match[1].trim();
    }
    if (!taxId) {
      const match = PARTY_TAX_ID.exec(compact);
      if (match?.[1]) taxId = match[1].toUpperCase();
    }
  }
  return { name, taxId };
}

function extractItems(lines: PdfTextLine[]): ParsedItem[] {
  const headerIndex = lines.findIndex((line) => {
    const compact = stripSpaces(line.text);
    return (
      compact.includes('项目名称') ||
      compact.includes('货物或应税劳务') ||
      (compact.includes('名称') && compact.includes('数量') && compact.includes('单价'))
    );
  });
  if (headerIndex < 0) return [];

  const items: ParsedItem[] = [];
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    const compact = stripSpaces(line.text);
    if (!compact) continue;
    if (/^(合计|价税合计|备注|开票人|销售方|购买方)/.test(compact)) break;

    const cells = line.text.split(/\s{2,}/).map((cell) => cell.trim()).filter(Boolean);
    // 列间距过窄时无法可靠拆分，宁可跳过也不写入错误明细
    if (cells.length < 5) continue;

    let cursor = cells.length - 1;
    const take = (predicate: (cell: string) => boolean): string | null => {
      if (cursor < 1) return null;
      const cell = cells[cursor]!;
      if (!predicate(cell)) return null;
      cursor -= 1;
      return cell;
    };

    const taxCell = take((cell) => MONEY_CELL.test(cell));
    let rateCell = take((cell) => RATE_CELL.test(cell));
    if (!rateCell && cursor >= 2) {
      // OCR 常把「6%」读成「606」：金额列两侧都是金额时，容忍该列的非标准写法
      const candidate = cells[cursor] ?? '';
      const amountCandidate = cells[cursor - 1] ?? '';
      const priceCandidate = cells[cursor - 2] ?? '';
      if (
        /^\d{1,3}\D{0,2}$/.test(candidate) &&
        MONEY_CELL.test(amountCandidate) &&
        MONEY_CELL.test(priceCandidate)
      ) {
        rateCell = take(() => true);
      }
    }
    const amountCell = take((cell) => MONEY_CELL.test(cell));
    const priceCell = take((cell) => MONEY_CELL.test(cell));
    const qtyCell = take((cell) => NUMERIC_CELL.test(cell));
    const unitCell = take((cell) => !MONEY_CELL.test(cell) && !RATE_CELL.test(cell) && cell.length <= 8);
    const specCell = take((cell) => !MONEY_CELL.test(cell) && !RATE_CELL.test(cell));
    const name = cells.slice(0, cursor + 1).join(' ').trim();

    if (!name) continue;
    items.push({
      name,
      spec: specCell,
      unit: unitCell,
      quantityText: qtyCell,
      unitPriceText: priceCell,
      taxRateText: rateCell,
      amountCents: amountCell ? parseMoneyToCents(amountCell) : null,
    });
    // 税额与税率仅用于展示，不进入明细主字段
    void taxCell;
    if (items.length >= 50) break;
  }
  return items;
}

function pickMoneyTokens(line: string): number[] {
  const tokens = line.match(/-?[\d,]+\.\d{2}/g) ?? [];
  return tokens.map((token) => parseMoneyToCents(token)).filter((value): value is number => value !== null);
}

interface VerticalPartyLabel {
  x: number;
  topY: number;
  bottomY: number;
}

function findVerticalLabels(fragments: PdfTextFragment[], chars: string[]): VerticalPartyLabel[] {
  const labels: VerticalPartyLabel[] = [];
  for (const first of fragments.filter((fragment) => fragment.text.trim() === chars[0])) {
    let current = first;
    const sequence = [first];
    for (const char of chars.slice(1)) {
      const next = fragments
        .filter(
          (fragment) =>
            fragment.text.trim() === char &&
            Math.abs(fragment.x - current.x) <= 4 &&
            current.y - fragment.y >= 5 &&
            current.y - fragment.y <= 30,
        )
        .sort((a, b) => b.y - a.y)[0];
      if (!next) break;
      sequence.push(next);
      current = next;
    }
    if (sequence.length === chars.length) {
      labels.push({
        x: Math.min(...sequence.map((fragment) => fragment.x)),
        topY: Math.max(...sequence.map((fragment) => fragment.y)),
        bottomY: Math.min(...sequence.map((fragment) => fragment.y)),
      });
    }
  }
  return labels.sort((a, b) => a.x - b.x);
}

function partyFromColumn(
  fragments: PdfTextFragment[],
  tableHeaderY: number,
): PartyInfo {
  const candidates = fragments.filter(
    (fragment) => fragment.y > tableHeaderY + 1,
  );
  let name: string | null = null;
  let taxId: string | null = null;

  const nameLabels = candidates
    .filter((fragment) => {
      const compact = stripSpaces(fragment.text);
      return compact.includes('名称') && !compact.includes('项目名称') && !compact.includes('货物或应税劳务');
    })
    .sort((a, b) => b.y - a.y);
  for (const label of nameLabels) {
    const row = candidates
      .filter((fragment) => Math.abs(fragment.y - label.y) <= 2.5 && fragment.x >= label.x - 1)
      .sort((a, b) => a.x - b.x);
    const rowText = row.map((fragment) => fragment.text).join(' ');
    const value = rowText.replace(/^[\s\S]*?名称[:：]?/, '').trim();
    if (value.length >= 2 && value !== '项目名称') {
      name = value;
      break;
    }
  }

  const taxLabels = candidates
    .filter((fragment) => /统一社会信用代码|纳税人识别号/.test(stripSpaces(fragment.text)))
    .sort((a, b) => b.y - a.y);
  for (const label of taxLabels) {
    const row = candidates
      .filter((fragment) => Math.abs(fragment.y - label.y) <= 2.5 && fragment.x >= label.x - 1)
      .sort((a, b) => a.x - b.x);
    const match = /([0-9A-Z]{15,20})/.exec(stripSpaces(row.map((fragment) => fragment.text).join('')));
    if (match?.[1]) {
      taxId = match[1].toUpperCase();
      break;
    }
  }
  if (!taxId) {
    for (const fragment of candidates) {
      const match = /([0-9A-Z]{15,20})/.exec(stripSpaces(fragment.text));
      if (match?.[1]) {
        taxId = match[1].toUpperCase();
        break;
      }
    }
  }
  return { name, taxId };
}

/**
 * 识别竖排的「购买方 / 销售方」标签：标签字符通常在同一 x 列逐字向下排列。
 * 找到左右两栏后，按栏位 x 区间读取名称和税号；表格区域整体排除，避免把
 * 「项目名称」当成销售方名称。
 */
function extractPartyColumns(fragments: PdfTextFragment[]): { buyer: PartyInfo; seller: PartyInfo } | null {
  if (!fragments.length) return null;
  const pages = [...new Set(fragments.map((fragment) => fragment.page))].sort((a, b) => a - b);
  for (const page of pages) {
    const pageFragments = fragments.filter((fragment) => fragment.page === page);
    const buyerLabels = findVerticalLabels(pageFragments, ['购', '买', '方']);
    const sellerLabels = findVerticalLabels(pageFragments, ['销', '售', '方']);
    if (!buyerLabels.length || !sellerLabels.length) continue;
    const buyerLabel = buyerLabels[0]!;
    const sellerLabel = sellerLabels.find((label) => label.x - buyerLabel.x > 100);
    if (!sellerLabel) continue;

    const tableHeaderY = Math.max(
      ...pageFragments
        .filter((fragment) => /项目名称|货物或应税劳务/.test(stripSpaces(fragment.text)))
        .map((fragment) => fragment.y),
      -Infinity,
    );
    const midX = (buyerLabel.x + sellerLabel.x) / 2;
    const buyerFragments = pageFragments.filter((fragment) => fragment.x < midX);
    const sellerFragments = pageFragments.filter((fragment) => fragment.x >= midX);
    return {
      buyer: partyFromColumn(buyerFragments, tableHeaderY),
      seller: partyFromColumn(sellerFragments, tableHeaderY),
    };
  }
  return null;
}

/**
 * 解析票面文字。仅做「尽力而为」的字段抽取：
 * 缺失字段留空并进入 missing，多候选值进入 conflicts，由人工核对。
 */
export function parseInvoiceText(
  lines: PdfTextLine[],
  text: string,
  fragments: PdfTextFragment[] = [],
): ParsedInvoice {
  const compactText = stripSpaces(text);
  const invoiceType = detectInvoiceType(lines, compactText);
  const warnings: string[] = [];
  const missing: string[] = [];
  const conflicts: Record<string, string[]> = {};
  const extension: Record<string, string> = {};

  const firstMatch = (pattern: RegExp, source = compactText): RegExpExecArray | null =>
    pattern.exec(source);

  // ── 发票号码 ────────────────────────────────────────────────
  let invoiceNumber: string | null = null;
  const numberMatch = firstMatch(/发票号码[:：]?([0-9]{8,20})/);
  if (numberMatch?.[1]) {
    invoiceNumber = numberMatch[1];
  } else if (invoiceType === 'digital_normal' || invoiceType === 'digital_special') {
    const twenty = firstMatch(/(?:^|[^0-9])(\d{20})(?:[^0-9]|$)/);
    if (twenty?.[1]) invoiceNumber = twenty[1];
  }
  if (!invoiceNumber) {
    const candidates = [...new Set(compactText.match(/(?<![0-9])\d{20}(?![0-9])/g) ?? [])];
    if (candidates.length === 1) invoiceNumber = candidates[0]!;
    else if (candidates.length > 1) conflicts.invoiceNumber = candidates;
  }

  // ── 发票代码 ────────────────────────────────────────────────
  const codeMatch = firstMatch(/发票代码[:：]?([0-9]{10,12})/);
  const invoiceCode = codeMatch?.[1] ?? null;

  // ── 开票日期 ────────────────────────────────────────────────
  let issueDate: string | null = null;
  const cnDate = firstMatch(/开票日期[:：]?(\d{4})年(\d{1,2})月(\d{1,2})日/);
  if (cnDate) issueDate = normalizeDate(cnDate[1]!, cnDate[2]!, cnDate[3]!);
  if (!issueDate) {
    const isoDate = firstMatch(/开票日期[:：]?(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (isoDate) issueDate = normalizeDate(isoDate[1]!, isoDate[2]!, isoDate[3]!);
  }

  // ── 购销双方 ────────────────────────────────────────────────
  const buyerIndex = lines.findIndex((line) => stripSpaces(line.text).includes('购买方'));
  const sellerIndex = lines.findIndex((line) => stripSpaces(line.text).includes('销售方'));
  let buyer: PartyInfo = { name: null, taxId: null };
  let seller: PartyInfo = { name: null, taxId: null };
  if (buyerIndex >= 0) {
    buyer = extractParty(extractBlock(lines, buyerIndex, /^(销售方|项目名称|货物或应税劳务|合计)/));
  }
  if (sellerIndex >= 0) {
    seller = extractParty(extractBlock(lines, sellerIndex, /^(项目名称|货物或应税劳务|合计|价税合计|备注)/));
  }
  if (!buyer.name) {
    const match = /购买方名称[:：]?([^\n]{2,60})/.exec(text);
    if (match?.[1]) buyer.name = match[1].trim();
  }
  if (!seller.name) {
    const match = /销售方名称[:：]?([^\n]{2,60})/.exec(text);
    if (match?.[1]) seller.name = match[1].trim();
  }

  const columnParties = extractPartyColumns(fragments);
  if (columnParties) {
    buyer = columnParties.buyer;
    seller = columnParties.seller;
  }

  // ── 金额 ────────────────────────────────────────────────────
  let amountExclTaxCents: number | null = null;
  let taxCents: number | null = null;
  let totalCents: number | null = null;

  const lowerMatch = firstMatch(/（小写）[^\d-]{0,6}(-?[\d,]+\.\d{2})/);
  if (lowerMatch?.[1]) totalCents = parseMoneyToCents(lowerMatch[1]);
  if (totalCents === null) {
    const upperLine = lines.find((line) => stripSpaces(line.text).includes('价税合计'));
    if (upperLine) {
      const compact = stripSpaces(upperLine.text);
      const wordsMatch = /价税合计（大写）(.+?)（小写）/.exec(compact);
      if (wordsMatch?.[1]) extension.totalInWords = wordsMatch[1];
      const tokens = pickMoneyTokens(upperLine.text);
      if (tokens.length) totalCents = tokens[tokens.length - 1]!;
    }
  }

  const sumLine = lines.find((line) => {
    const compact = stripSpaces(line.text);
    return (
      compact.includes('合计') &&
      !compact.includes('价税合计') &&
      !compact.includes('大写') &&
      !compact.includes('小写')
    );
  });
  if (sumLine) {
    const tokens = pickMoneyTokens(sumLine.text);
    if (tokens.length >= 2) {
      amountExclTaxCents = tokens[0]!;
      taxCents = tokens[1]!;
    } else if (tokens.length === 1) {
      amountExclTaxCents = tokens[0]!;
    }
  }

  if (totalCents !== null && amountExclTaxCents !== null && taxCents !== null) {
    if (amountExclTaxCents + taxCents !== totalCents) {
      conflicts.totalCents = [
        `价税合计 ${totalCents}`,
        `金额+税额 ${amountExclTaxCents + taxCents}`,
      ];
      warnings.push('价税合计与小写金额、税额之和不一致，请人工核对');
    }
  }
  if (totalCents === null) {
    if (amountExclTaxCents !== null && taxCents !== null) {
      totalCents = amountExclTaxCents + taxCents;
      warnings.push('未找到价税合计，已按金额+税额推算');
    } else if (amountExclTaxCents !== null) {
      totalCents = amountExclTaxCents;
    }
  }
  if (amountExclTaxCents === null && totalCents !== null && taxCents !== null) {
    amountExclTaxCents = totalCents - taxCents;
  }
  if (taxCents === null && totalCents !== null && amountExclTaxCents !== null) {
    taxCents = totalCents - amountExclTaxCents;
  }

  // ── 备注 / 开票人 ──────────────────────────────────────────
  let remark: string | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const compact = stripSpaces(lines[index]!.text);
    if (!compact.startsWith('备注')) continue;
    const value = compact.replace(/^备注[:：]?/, '').trim();
    if (value) remark = value;
    else if (lines[index + 1]) remark = lines[index + 1]!.text.trim();
    break;
  }
  const issuerMatch = /开票人[:：]?([^\s:：]{1,20})/.exec(compactText);
  const issuerName = issuerMatch?.[1] ?? null;

  const isRed =
    /红字|红冲|负数/.test(compactText.slice(0, 400)) || (totalCents !== null && totalCents < 0);

  // ── 明细与缺失 ─────────────────────────────────────────────
  const items = extractItems(lines);

  if (!invoiceNumber) missing.push('invoiceNumber');
  if (!issueDate) missing.push('issueDate');
  if (totalCents === null) missing.push('totalCents');
  if (!seller.name) missing.push('sellerName');
  if (!buyer.name) missing.push('buyerName');
  if (invoiceType === 'unknown') missing.push('invoiceType');

  void invoiceCode;
  return {
    invoiceType,
    invoiceCode: invoiceCode ? normalizeInvoiceCode(invoiceCode) : null,
    invoiceNumber: invoiceNumber ? normalizeInvoiceNumber(invoiceNumber) : null,
    issueDate,
    buyerName: buyer.name,
    buyerTaxId: buyer.taxId ? normalizeTaxId(buyer.taxId) : null,
    sellerName: seller.name,
    sellerTaxId: seller.taxId ? normalizeTaxId(seller.taxId) : null,
    amountExclTaxCents,
    taxCents,
    totalCents,
    remark,
    issuerName,
    isRed,
    items,
    extension,
    warnings,
    missing,
    conflicts,
  };
}
