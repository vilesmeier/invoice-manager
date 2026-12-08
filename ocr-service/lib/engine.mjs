import { resolve } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorker } from 'tesseract.js';
import { extractPdfImages } from './pdf-images.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;

function joinWords(words) {
  const items = [...words].sort((a, b) => a.bbox.x0 - b.bbox.x0);
  let text = '';
  let previousRight = null;
  let previousChar = '';
  for (const word of items) {
    const value = word.text.trim();
    if (!value) continue;
    if (previousRight !== null) {
      const gap = word.bbox.x0 - previousRight;
      const nextChar = value[0];
      if (gap > 14) text += '  ';
      else if (gap > 2.5 && !(CJK.test(previousChar) && CJK.test(nextChar))) text += ' ';
    }
    text += value;
    previousRight = word.bbox.x1;
    previousChar = value[value.length - 1];
  }
  return text.trim();
}

function extractLines(result, page) {
  const lines = [];
  for (const block of result.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        const text = joinWords(line.words ?? []);
        if (!text) continue;
        lines.push({ page, x: line.bbox.x0, y: line.bbox.y0, text });
      }
    }
  }
  return lines;
}

export async function createOcrEngine(options = {}) {
  const lang = options.lang ?? process.env.OCR_LANG ?? 'chi_sim';
  const dpi = Number(options.dpi ?? process.env.OCR_DPI ?? 200);
  const maxPages = Number(options.maxPages ?? process.env.OCR_MAX_PAGES ?? 5);
  const langPath = resolve(options.langPath ?? process.env.OCR_TESSDATA ?? resolve(here, '..', 'tessdata'));
  const cachePath = resolve(options.cachePath ?? process.env.OCR_CACHE ?? resolve(here, '..', 'tessdata-cache'));

  const worker = await createWorker(lang, 1, {
    langPath,
    cachePath,
    gzip: true,
    logger: () => undefined,
  });

  async function recognizePdf(buffer) {
    const started = Date.now();
    const images = extractPdfImages(buffer, { maxImages: maxPages });
    if (!images.length) {
      return {
        engine: 'tesseract.js',
        lang,
        dpi,
        pages: [],
        lines: [],
        text: '',
        warning: 'no_embedded_images',
        durationMs: Date.now() - started,
      };
    }
    const pages = [];
    const lines = [];
    for (const [index, image] of images.entries()) {
      const pageNumber = index + 1;
      const { data: result } = await worker.recognize(image.data, {}, { text: true, blocks: true });
      const pageLines = extractLines(result, pageNumber);
      pages.push({
        page: pageNumber,
        width: image.width,
        height: image.height,
        text: pageLines.map((line) => line.text).join('\n'),
      });
      lines.push(...pageLines);
    }
    return {
      engine: 'tesseract.js',
      lang,
      dpi,
      pages,
      lines,
      text: pages.map((page) => page.text).join('\n'),
      durationMs: Date.now() - started,
    };
  }

  async function recognizeImage(buffer) {
    const started = Date.now();
    const { data: result } = await worker.recognize(buffer, {}, { text: true, blocks: true });
    const lines = extractLines(result, 1);
    return {
      engine: 'tesseract.js',
      lang,
      dpi,
      pages: [{ page: 1, width: 0, height: 0, text: lines.map((line) => line.text).join('\n') }],
      lines,
      text: lines.map((line) => line.text).join('\n'),
      durationMs: Date.now() - started,
    };
  }

  return {
    lang,
    dpi,
    maxPages,
    recognizePdf,
    recognizeImage,
    async close() {
      await worker.terminate();
    },
  };
}
