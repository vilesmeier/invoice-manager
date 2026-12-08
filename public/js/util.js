export function esc(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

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

export function moneyText(cents) {
  if (cents === null || cents === undefined) return '—';
  return cents < 0 ? `-¥${fmtMoney(Math.abs(cents))}` : `¥${fmtMoney(cents)}`;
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
  const cents = Number.parseInt(intPart, 10) * 100 + Number.parseInt((fracPart + '00').slice(0, 2), 10);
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

export function formatDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

let toastTimer = null;
export function toast(message, type = 'info') {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.className = `toast${type === 'error' ? ' error' : ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3200);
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
    manual: '人工',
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
  const path = raw || '/inbox';
  const segments = path.split('/').filter(Boolean);
  return { path, segments };
}
