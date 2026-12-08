import type { Response } from 'express';

/** CSV 转义：逗号、引号、换行时加引号，与现有发票导出一致。 */
export function escapeCsv(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function csvText(rows: string[][]): string {
  return rows.map((row) => row.map(escapeCsv).join(',')).join('\r\n');
}

export function sendCsv(
  res: Response,
  rows: string[][],
  options: { asciiName: string; displayName: string },
): void {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${options.asciiName.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(
      options.displayName,
    )}`,
  );
  res.send(`\uFEFF${csvText(rows)}`);
}
