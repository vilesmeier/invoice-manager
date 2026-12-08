import { inflateSync } from 'node:zlib';
import { createCanvas } from '@napi-rs/canvas';

/**
 * 从 PDF 中直接抽取内嵌图像（扫描件的主体内容）。
 * 支持 DCTDecode（JPEG）与 FlateDecode + 8bit Gray/RGB；
 * 不依赖整页渲染，避免 Node 端 canvas 渲染栅格图时的兼容性问题。
 */
export function extractPdfImages(buffer, { maxImages = 10 } = {}) {
  const text = buffer.toString('latin1');
  const images = [];
  const marker = /\/Subtype\s*\/Image/g;
  let match;
  while ((match = marker.exec(text)) && images.length < maxImages) {
    const dictStart = text.lastIndexOf('<<', match.index);
    const streamIndex = text.indexOf('stream', match.index);
    if (dictStart < 0 || streamIndex < 0) continue;
    const dict = text.slice(dictStart, streamIndex);

    const width = Number(/\/Width\s+(\d+)/.exec(dict)?.[1] ?? 0);
    const height = Number(/\/Height\s+(\d+)/.exec(dict)?.[1] ?? 0);
    const bits = Number(/\/BitsPerComponent\s+(\d+)/.exec(dict)?.[1] ?? 8);
    if (!width || !height || bits !== 8) continue;

    let length = Number(/\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict)?.[1] ?? 0);
    if (!length) {
      const indirect = /\/Length\s+(\d+)\s+\d+\s+R/.exec(dict);
      if (indirect) {
        const objectMatch = new RegExp(`${indirect[1]}\\s+0\\s+obj\\s+(\\d+)`).exec(text);
        if (objectMatch) length = Number(objectMatch[1]);
      }
    }

    let dataStart = streamIndex + 'stream'.length;
    if (text[dataStart] === '\r') dataStart += 1;
    if (text[dataStart] === '\n') dataStart += 1;
    let dataEnd = length ? dataStart + length : text.indexOf('endstream', dataStart);
    if (!length) dataEnd = text.lastIndexOf('\n', dataEnd);
    if (dataEnd <= dataStart) continue;
    const raw = buffer.subarray(dataStart, dataEnd);

    const filters = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(dict)?.[1] ?? '';
    const colorSpace = /\/ColorSpace\s*\/(\w+)/.exec(dict)?.[1] ?? 'DeviceGray';

    try {
      if (/DCTDecode/.test(filters)) {
        images.push({ width, height, format: 'jpeg', data: raw });
      } else if (/FlateDecode/.test(filters)) {
        const inflated = inflateSync(raw);
        const png = rawToPng(inflated, width, height, colorSpace, dict);
        if (png) images.push({ width, height, format: 'png', data: png });
      }
    } catch {
      // 单张图像解码失败不影响其它页
    }
  }
  return images;
}

function rawToPng(inflated, width, height, colorSpace, dict) {
  const components = colorSpace === 'DeviceRGB' || colorSpace === 'RGB' ? 3 : colorSpace === 'DeviceCMYK' ? 4 : 1;
  let pixels = inflated;

  const predictor = Number(/\/Predictor\s+(\d+)/.exec(dict)?.[1] ?? 1);
  if (predictor >= 10) {
    pixels = undoPngPredictor(inflated, width, height, components);
  }

  const expected = width * height * components;
  if (pixels.length < expected) return null;

  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  const imageData = context.createImageData(width, height);
  for (let index = 0; index < width * height; index += 1) {
    const source = index * components;
    const target = index * 4;
    if (components === 1) {
      const gray = pixels[source];
      imageData.data[target] = gray;
      imageData.data[target + 1] = gray;
      imageData.data[target + 2] = gray;
    } else if (components === 3) {
      imageData.data[target] = pixels[source];
      imageData.data[target + 1] = pixels[source + 1];
      imageData.data[target + 2] = pixels[source + 2];
    } else {
      const c = pixels[source] / 255;
      const m = pixels[source + 1] / 255;
      const y = pixels[source + 2] / 255;
      const k = pixels[source + 3] / 255;
      imageData.data[target] = Math.round(255 * (1 - c) * (1 - k));
      imageData.data[target + 1] = Math.round(255 * (1 - m) * (1 - k));
      imageData.data[target + 2] = Math.round(255 * (1 - y) * (1 - k));
    }
    imageData.data[target + 3] = 255;
  }
  context.putImageData(imageData, 0, 0);
  return canvas.toBuffer('image/png');
}

function undoPngPredictor(data, width, height, components) {
  const rowLength = width * components;
  const stride = rowLength + 1;
  const output = Buffer.alloc(rowLength * height);
  let previous = Buffer.alloc(rowLength);
  for (let row = 0; row < height; row += 1) {
    const filter = data[row * stride];
    const source = data.subarray(row * stride + 1, row * stride + 1 + rowLength);
    const current = Buffer.from(source);
    for (let index = 0; index < rowLength; index += 1) {
      const left = index >= components ? current[index - components] : 0;
      const up = previous[index];
      const upLeft = index >= components ? previous[index - components] : 0;
      if (filter === 1) current[index] = (current[index] + left) & 0xff;
      else if (filter === 2) current[index] = (current[index] + up) & 0xff;
      else if (filter === 3) current[index] = (current[index] + Math.floor((left + up) / 2)) & 0xff;
      else if (filter === 4) current[index] = (current[index] + paeth(left, up, upLeft)) & 0xff;
    }
    current.copy(output, row * rowLength);
    previous = current;
  }
  return output;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}
