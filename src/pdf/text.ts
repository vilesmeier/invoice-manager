import { resolve } from 'node:path';

export interface PdfTextLine {
  page: number;
  text: string;
  y: number;
  x: number;
}

export interface PdfTextFragment {
  page: number;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfTextResult {
  pageCount: number;
  lines: PdfTextLine[];
  text: string;
  charCount: number;
  fragments: PdfTextFragment[];
}

interface PdfjsModule {
  getDocument: (options: Record<string, unknown>) => { promise: Promise<PdfDocumentLike> };
}

interface PdfDocumentLike {
  numPages: number;
  getPage: (index: number) => Promise<PdfPageLike>;
  destroy: () => Promise<void>;
}

interface PdfPageLike {
  getTextContent: (options?: Record<string, unknown>) => Promise<{ items: PdfTextItemLike[] }>;
}

interface PdfTextItemLike {
  str?: string;
  width?: number;
  height?: number;
  transform?: number[];
}

let pdfjsPromise: Promise<PdfjsModule> | null = null;

async function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs') as unknown as Promise<PdfjsModule>;
  }
  return pdfjsPromise;
}

const Y_TOLERANCE = 3.2;

function joinLineItems(items: Array<{ str: string; x: number; width: number }>): string {
  let text = '';
  let previousRight: number | null = null;
  for (const item of items) {
    if (previousRight !== null) {
      const gap = item.x - previousRight;
      if (gap > 14) text += '  ';
      else if (gap > 2.5) text += ' ';
    }
    text += item.str;
    previousRight = item.x + (Number.isFinite(item.width) ? item.width : 0);
  }
  return text.replace(/[ \t]+$/g, '').trim();
}

/**
 * 提取 PDF 文字层并重建视觉行。
 * 坐标来自文本矩阵：y 越大越靠上，同一页内按 y 降序、x 升序排列。
 */
export async function extractPdfText(
  data: Uint8Array,
  options: { maxPages?: number } = {},
): Promise<PdfTextResult> {
  const pdfjs = await loadPdfjs();
  const nodeModules = resolve(process.cwd(), 'node_modules', 'pdfjs-dist');
  const loading = pdfjs.getDocument({
    data,
    useSystemFonts: false,
    isEvalSupported: false,
    useWorkerFetch: false,
    disableFontFace: true,
    cMapUrl: resolve(nodeModules, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: resolve(nodeModules, 'standard_fonts') + '/',
    verbosity: 0,
  });
  const doc = await loading.promise;
  const maxPages = Math.max(1, options.maxPages ?? doc.numPages);
  const lines: PdfTextLine[] = [];
  const allFragments: PdfTextFragment[] = [];

  try {
    for (let pageNumber = 1; pageNumber <= Math.min(doc.numPages, maxPages); pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const fragments: Array<{ page: number; str: string; x: number; y: number; width: number; height: number }> = [];
      for (const item of content.items) {
        const str = typeof item.str === 'string' ? item.str : '';
        if (!str.trim()) continue;
        const transform = Array.isArray(item.transform) ? item.transform : [0, 0, 0, 0, 0, 0];
        const fragment = {
          page: pageNumber,
          str,
          x: Number(transform[4] ?? 0),
          y: Number(transform[5] ?? 0),
          width: Number(item.width ?? 0),
          height: Number(item.height ?? 0),
        };
        fragments.push(fragment);
        allFragments.push({
          page: fragment.page,
          text: fragment.str,
          x: fragment.x,
          y: fragment.y,
          width: fragment.width,
          height: fragment.height,
        });
      }

      fragments.sort((a, b) => (Math.abs(a.y - b.y) > Y_TOLERANCE ? b.y - a.y : a.x - b.x));

      let bucket: typeof fragments = [];
      let bucketY = Number.NaN;
      const flush = (): void => {
        if (!bucket.length) return;
        const sorted = [...bucket].sort((a, b) => a.x - b.x);
        const text = joinLineItems(sorted);
        if (text) {
          lines.push({ page: pageNumber, text, y: Math.round(bucketY * 10) / 10, x: sorted[0]!.x });
        }
        bucket = [];
      };

      for (const fragment of fragments) {
        if (bucket.length && Math.abs(fragment.y - bucketY) > Y_TOLERANCE) {
          flush();
        }
        if (!bucket.length) bucketY = fragment.y;
        bucket.push(fragment);
      }
      flush();
    }
  } finally {
    await doc.destroy();
  }

  const text = lines.map((line) => line.text).join('\n');
  return {
    pageCount: doc.numPages,
    lines,
    text,
    charCount: text.replace(/\s/g, '').length,
    fragments: allFragments,
  };
}

export async function countPdfPages(data: Uint8Array): Promise<number> {
  const pdfjs = await loadPdfjs();
  const loading = pdfjs.getDocument({
    data,
    useSystemFonts: false,
    isEvalSupported: false,
    useWorkerFetch: false,
    verbosity: 0,
  });
  const doc = await loading.promise;
  const pages = doc.numPages;
  await doc.destroy();
  return pages;
}
