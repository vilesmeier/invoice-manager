import { esc } from './util.js';

/* ── 图标 ──────────────────────────────────────────────────────────────
   统一 24×24 网格、1.7 描边；只使用 currentColor，不引入外部资源。 */
const ICONS = {
  ledger: `
    <rect x="4" y="3" width="16" height="18" rx="2.5"/>
    <path d="M8 8h8M8 12h8M8 16h5"/>`,
  folder: `
    <path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>`,
  wallet: `
    <path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6.5A2.5 2.5 0 0 1 4 16.5z"/>
    <path d="M4 8h13.5A2.5 2.5 0 0 1 20 10.5v1H15a2 2 0 0 0 0 4h5v1"/>`,
  spark: `
    <path d="M12 3.5 13.7 9l5.5 1.7-5.5 1.7L12 18l-1.7-5.6L4.8 10.7 10.3 9z"/>
    <path d="M18.5 16.5 19.2 19l2.3.8-2.3.8-.7 2.4"/>`,
  users: `
    <circle cx="9" cy="8" r="3.2"/>
    <path d="M3.5 19.5c.6-3.1 2.8-5 5.5-5s4.9 1.9 5.5 5"/>
    <path d="M16 5.2a3 3 0 0 1 0 5.7M17.4 14.8c1.8.6 2.8 2.2 3.1 4.2"/>`,
  settings: `
    <path d="M4 7h10M18 7h2M4 17h2M10 17h10"/>
    <circle cx="16" cy="7" r="2.2"/><circle cx="8" cy="17" r="2.2"/>`,
  upload: `
    <path d="M12 16V4M7.5 8.5 12 4l4.5 4.5"/>
    <path d="M4 15.5v2A2.5 2.5 0 0 0 6.5 20h11a2.5 2.5 0 0 0 2.5-2.5v-2"/>`,
  search: `<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>`,
  filter: `
    <path d="M4 6h16M7 12h10M10 18h4"/>`,
  close: `<path d="m6 6 12 12M18 6 6 18"/>`,
  'chevron-down': `<path d="m6 9 6 6 6-6"/>`,
  'chevron-right': `<path d="m9 6 6 6-6 6"/>`,
  'chevron-left': `<path d="m15 6-6 6 6 6"/>`,
  'arrow-left': `<path d="M20 12H4M10 6l-6 6 6 6"/>`,
  'arrow-right': `<path d="M4 12h16M14 6l6 6-6 6"/>`,
  'arrow-up-right': `<path d="M7 17 17 7M8 7h9v9"/>`,
  check: `<path d="m5 12 4.5 4.5L19 7"/>`,
  'check-circle': `<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12 2.5 2.5 4.5-5"/>`,
  alert: `<path d="M12 4 3.5 19h17z"/><path d="M12 9v4.5M12 17h.01"/>`,
  info: `<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>`,
  copy: `
    <rect x="9" y="9" width="11" height="11" rx="2"/>
    <path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"/>`,
  download: `<path d="M12 4v12M7.5 11.5 12 16l4.5-4.5"/><path d="M4 20h16"/>`,
  plus: `<path d="M12 5v14M5 12h14"/>`,
  eye: `<path d="M2.8 12s3.4-5.5 9.2-5.5S21.2 12 21.2 12s-3.4 5.5-9.2 5.5S2.8 12 2.8 12Z"/><circle cx="12" cy="12" r="2.4"/>`,
  file: `<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>`,
  external: `<path d="M14 4h6v6M20 4l-9 9"/><path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4"/>`,
  trash: `<path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v5M14 11v5"/>`,
  refresh: `<path d="M20 11a8 8 0 1 0-2.2 6.2"/><path d="M20 4v7h-7"/>`,
  calendar: `<rect x="3.5" y="5" width="17" height="16" rx="2"/><path d="M8 3v4M16 3v4M3.5 10h17"/>`,
  'more-horizontal': `<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>`,
  logout: `<path d="M10 5H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h5"/><path d="M16 8l4 4-4 4M20 12H9"/>`,
  inbox: `
    <path d="M4 5h16v14H4z"/><path d="M4 13h4l1.5 2h5L16 13h4"/>`,
  banknote: `
    <rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M7 9h.01M17 15h.01"/>`,
  mail: `<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>`,
  key: `<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8M16 4h4v4"/>`,
  clock: `<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>`,
  send: `<path d="M4 12 20 4l-6.5 16-3-6.5z"/><path d="M10.5 13.5 20 4"/>`,
  link: `<path d="M10 13a4 4 0 0 0 5.7 0l2.8-2.8A4 4 0 0 0 12.8 4.5l-1.6 1.6"/><path d="M14 11a4 4 0 0 0-5.7 0l-2.8 2.8a4 4 0 0 0 5.7 5.7l1.6-1.6"/>`,
  lock: `<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>`,
  receipt: `
    <path d="M6 3h12v18l-2.5-1.5L13 21l-2.5-1.5L8 21l-2-1.5z"/>
    <path d="M9 8h6M9 12h6M9 16h4"/>`,
  menu: `<path d="M4 7h16M4 12h16M4 17h16"/>`,
  user: `<circle cx="12" cy="8" r="3.5"/><path d="M4.5 20c.7-3.6 3.4-5.8 7.5-5.8s6.8 2.2 7.5 5.8"/>`,
  bank: `<path d="M3 9 12 4l9 5M5 10v7M9.5 10v7M14.5 10v7M19 10v7M3 20h18"/>`,
  sliders: `<path d="M4 7h7M15 7h5M4 17h5M13 17h7"/><circle cx="13" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>`,
  shield: `<path d="M12 3.5 19 6v6c0 4-3 7.4-7 8.5-4-1.1-7-4.5-7-8.5V6z"/><path d="m9 12 2 2 4-4"/>`,
  paperclip: `<path d="m9 12.5 5.7-5.7a3.2 3.2 0 1 1 4.5 4.5l-7.9 7.9a5 5 0 0 1-7.1-7.1l7.4-7.4"/>`,
  edit: `<path d="M4 20h4l11-11a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>`,
  'x-circle': `<circle cx="12" cy="12" r="8.5"/><path d="m9 9 6 6M15 9l-6 6"/>`,
  'alert-circle': `<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V13M12 16h.01"/>`,
  'arrow-down-left': `<path d="M17 7 7 17M16 17H7V8"/>`,
  'list-checks': `<path d="M4 6h2M10 6h10M4 12h2M10 12h10M4 18h2M10 18h10"/>`,
  phone: `<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>`,
};

export function icon(name, size = 18, className = '') {
  const body = ICONS[name] ?? ICONS.file;
  return `<svg class="icon ${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"
    aria-hidden="true" focusable="false">${body}</svg>`;
}

/* ── 状态与来源 ─────────────────────────────────────────────────────── */

const STATUS_TONES = {
  pending: 'info',
  recognizing: 'info',
  needs_review: 'warn',
  confirmed: 'success',
  failed: 'danger',
  unreimbursed: 'neutral',
  reimbursed: 'warn',
  received: 'success',
  draft: 'warn',
  registered: 'success',
  active: 'success',
  reversed: 'neutral',
  skipped: 'neutral',
  partial: 'warn',
  imported: 'success',
  error: 'danger',
  syncing: 'info',
  idle: 'neutral',
};

export function statusTone(status) {
  return STATUS_TONES[status] ?? 'neutral';
}

export function statusBadge(status, label, options = {}) {
  const tone = options.tone ?? statusTone(status);
  const pulse = ['recognizing', 'syncing'].includes(status) ? ' is-live' : '';
  return `<span class="status status-${tone}${pulse}" data-status="${esc(status)}">
    <span class="status-dot" aria-hidden="true"></span><span>${esc(label)}</span>
  </span>`;
}

const SOURCE_LABELS = {
  text_layer: '文字层',
  ocr: 'OCR',
  vision: '视觉模型',
  manual: '人工',
};

export function sourceChip(source) {
  if (!source) return '';
  return `<span class="source-chip source-${esc(source)}" title="识别来源">${icon(
    source === 'manual' ? 'user' : 'spark',
    12,
  )}${esc(SOURCE_LABELS[source] ?? source)}</span>`;
}

/* ── 页面构件 ───────────────────────────────────────────────────────── */

export function pageHeader({ eyebrow = '', title, description = '', actions = '', back = null }) {
  return `<header class="page-head">
    ${back ? `<a class="back-link" href="${esc(back.href)}">${icon('arrow-left', 15)}${esc(back.label)}</a>` : ''}
    <div class="page-head-row">
      <div class="page-head-text">
        ${eyebrow ? `<div class="eyebrow">${esc(eyebrow)}</div>` : ''}
        <h1 class="page-title">${title}</h1>
        ${description ? `<p class="page-desc">${description}</p>` : ''}
      </div>
      ${actions ? `<div class="page-actions">${actions}</div>` : ''}
    </div>
  </header>`;
}

export function emptyState({ iconName = 'receipt', title, body = '', action = '', compact = false }) {
  return `<div class="empty-state${compact ? ' empty-compact' : ''}">
    <div class="empty-icon">${icon(iconName, 22)}</div>
    <h3>${esc(title)}</h3>
    ${body ? `<p>${body}</p>` : ''}
    ${action ? `<div class="empty-action">${action}</div>` : ''}
  </div>`;
}

export function errorState({ title = '加载失败', body = '', retryLabel = '重试', retry = 'data-retry', extra = '' }) {
  return `<div class="error-state">
    <div class="empty-icon danger">${icon('alert-circle', 22)}</div>
    <h3>${esc(title)}</h3>
    ${body ? `<p>${esc(body)}</p>` : ''}
    <div class="empty-action">
      <button class="btn btn-sm" type="button" ${retry}>${icon('refresh', 14)}${esc(retryLabel)}</button>
      ${extra}
    </div>
  </div>`;
}

export function statCard({ label, value, foot = '', tone = '', action = '', tag = 'div' }) {
  const content = `<div class="stat-label">${esc(label)}</div>
    <div class="stat-value ${tone ? `tone-${tone}` : ''}">${value}</div>
    ${foot ? `<div class="stat-foot">${foot}</div>` : ''}`;
  if (action) {
    return `<button class="stat stat-action ${tone ? `stat-${tone}` : ''}" type="button" ${action}>
      ${content}<span class="stat-jump">${icon('arrow-up-right', 13)}</span>
    </button>`;
  }
  const Tag = tag;
  return `<${Tag} class="stat ${tone ? `stat-${tone}` : ''}">${content}</${Tag}>`;
}

export function skeletonRows(rows = 6, cols = 7) {
  return Array.from({ length: rows })
    .map(
      () => `<tr class="skeleton-row">${Array.from({ length: cols })
        .map(
          (_, index) =>
            `<td><span class="skeleton" style="width:${index === 0 ? '14px' : index === 4 ? '80%' : '60%'}"></span></td>`,
        )
        .join('')}</tr>`,
    )
    .join('');
}

/* ── 弹窗 ───────────────────────────────────────────────────────────── */

function prepareDialog(dialog) {
  document.body.appendChild(dialog);
  const previouslyFocused = document.activeElement;
  const close = () => {
    if (dialog.open) dialog.close();
  };
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus({ preventScroll: true });
  });
  dialog.querySelectorAll('[data-dialog-close]').forEach((button) => {
    button.addEventListener('click', close);
  });
  dialog.showModal();
  const first = dialog.querySelector(
    'input:not([type="hidden"]):not([readonly]), select, textarea, button:not([data-dialog-close]):not(:disabled)',
  );
  requestAnimationFrame(() => first?.focus({ preventScroll: true }));
  return { close };
}

export function openDialog({ title, description = '', body, footer = '', size = '', onMount = null }) {
  const dialog = document.createElement('dialog');
  dialog.className = `dialog${size ? ` dialog-${size}` : ''}`;
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `
    <div class="dialog-head">
      <div>
        <h3>${esc(title)}</h3>
        ${description ? `<p>${esc(description)}</p>` : ''}
      </div>
      <button class="icon-btn" type="button" data-dialog-close aria-label="关闭">${icon('close', 18)}</button>
    </div>
    <div class="dialog-body">${body}</div>
    ${footer ? `<div class="dialog-foot">${footer}</div>` : ''}
  `;
  const { close } = prepareDialog(dialog);
  if (onMount) onMount({ dialog, close });
  return { dialog, close };
}

export function openFormDialog({
  title,
  description = '',
  body,
  submitLabel = '保存',
  cancelLabel = '取消',
  danger = false,
  size = '',
  submitDisabled = false,
  onSubmit,
}) {
  const dialog = document.createElement('dialog');
  dialog.className = `dialog${size ? ` dialog-${size}` : ''}`;
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `
    <form class="dialog-form" novalidate>
      <div class="dialog-head">
        <div>
          <h3>${esc(title)}</h3>
          ${description ? `<p>${esc(description)}</p>` : ''}
        </div>
        <button class="icon-btn" type="button" data-dialog-close aria-label="关闭">${icon('close', 18)}</button>
      </div>
      <div class="dialog-body">
        ${body}
        <div class="form-error" data-form-error hidden></div>
      </div>
      <div class="dialog-foot">
        <button class="btn" type="button" data-dialog-close>${esc(cancelLabel)}</button>
        <button class="btn ${danger ? 'btn-danger-solid' : 'btn-primary'}" type="submit" ${
          submitDisabled ? 'disabled' : ''
        }>${esc(submitLabel)}</button>
      </div>
    </form>
  `;
  const { close } = prepareDialog(dialog);
  const form = dialog.querySelector('form');
  const errorBox = dialog.querySelector('[data-form-error]');
  const submit = dialog.querySelector('button[type="submit"]');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorBox.hidden = true;
    submit.disabled = true;
    const original = submit.textContent;
    submit.textContent = '处理中…';
    try {
      const done = await onSubmit({ dialog, close, form });
      if (done !== false) close();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
      submit.disabled = false;
      submit.textContent = original;
    }
  });
  return { dialog, close };
}

export function confirmDialog({
  title,
  body,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = true,
}) {
  return new Promise((resolve) => {
    let settled = false;
    const { dialog, close } = openFormDialog({
      title,
      body: `<p class="dialog-copy">${body}</p>`,
      submitLabel: confirmLabel,
      cancelLabel,
      danger,
      onSubmit: async () => {
        settled = true;
        resolve(true);
      },
    });
    dialog.addEventListener('close', () => {
      if (!settled) resolve(false);
    });
    void close;
  });
}

export function setButtonBusy(button, busy, label = '处理中…') {
  if (!button) return () => {};
  const original = button.innerHTML;
  if (busy) {
    button.disabled = true;
    button.classList.add('is-busy');
    button.innerHTML = `<span class="spinner" aria-hidden="true"></span>${esc(label)}`;
  }
  return () => {
    button.disabled = false;
    button.classList.remove('is-busy');
    button.innerHTML = original;
  };
}

export function filterChip(label, key, value = '') {
  return `<span class="filter-chip">${esc(label)}<button type="button" data-remove-filter="${esc(
    key,
  )}" data-filter-value="${esc(value)}" aria-label="移除筛选：${esc(label)}">${icon('close', 12)}</button></span>`;
}
