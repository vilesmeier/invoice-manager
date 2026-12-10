export function esc(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 整数分 → 千分位金额文本（不含货币符号）。 */
export function fmtMoney(cents) {
  if (cents === null || cents === undefined || Number.isNaN(Number(cents))) return '—';
  const value = Math.trunc(Number(cents));
  const negative = value < 0;
  const absolute = Math.abs(value);
  const yuan = Math.floor(absolute / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = String(absolute % 100).padStart(2, '0');
  return `${negative ? '-' : ''}${yuan}.${fraction}`;
}

/** 整数分 → 带 ¥ 的金额文本。负数写成 -¥1,234.00。 */
export function moneyText(cents) {
  if (cents === null || cents === undefined) return '—';
  return Number(cents) < 0 ? `-¥${fmtMoney(Math.abs(Number(cents)))}` : `¥${fmtMoney(cents)}`;
}

export function centsFromYuan(value, field = '金额') {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  const normalized = text.replace(/[¥￥,\s]/g, '');
  if (!/^-?\d+(\.\d{1,2})?$/.test(normalized)) {
    throw new Error(`${field}格式不正确，应形如 1234.56`);
  }
  const negative = normalized.startsWith('-');
  const [intPart, fracPart = ''] = normalized.replace('-', '').split('.');
  const cents =
    Number.parseInt(intPart, 10) * 100 + Number.parseInt((fracPart + '00').slice(0, 2), 10);
  return negative ? -cents : cents;
}

export function yuanFromCents(cents) {
  if (cents === null || cents === undefined) return '';
  return fmtMoney(cents).replace(/,/g, '');
}

export function todayIso() {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

export function formatDate(iso) {
  if (!iso) return '—';
  return String(iso).slice(0, 10);
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatBytes(bytes) {
  const value = Number(bytes ?? 0);
  if (!Number.isFinite(value) || value <= 0) return '0 KB';
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export function initials(name) {
  const text = String(name ?? '').trim();
  if (!text) return '·';
  return text.slice(0, 1).toUpperCase();
}

let toastTimer = null;
export function toast(message, type = 'info') {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.className = `toast toast-${type}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, type === 'error' ? 4600 : 3200);
}

export function badge(status, label) {
  return `<span class="badge badge-${esc(status)}">${esc(label)}</span>`;
}

export function sourceBadge(source) {
  if (!source) return '';
  const labels = {
    text_layer: 'PDF 文字层',
    ocr: 'DeepSeek OCR',
    vision: '视觉模型',
    manual: '人工录入',
  };
  return `<span class="badge badge-${esc(source)}">${esc(labels[source] ?? source)}</span>`;
}

export function debounce(fn, delay = 280) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

export function parseHash() {
  const raw = (location.hash || '#/inbox').replace(/^#/, '');
  const [pathPart, queryPart = ''] = raw.split('?');
  const path = pathPart || '/inbox';
  const segments = path.split('/').filter(Boolean);
  const params = new URLSearchParams(queryPart);
  return { path, segments, params };
}

export function sumCents(items, pick = (item) => item.totalCents) {
  return items.reduce((total, item) => total + Number(pick(item) ?? 0), 0);
}

/** 复制文本；优先使用 Clipboard API，失败时回退到隐藏 textarea。 */
export async function copyText(text) {
  const value = String(text ?? '');
  if (!value) throw new Error('没有可复制的内容');
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // 继续尝试兼容方案
  }
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '-1000px';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand?.('copy');
  area.remove();
  if (!ok) throw new Error('复制失败，请手动选择票号');
  return true;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
