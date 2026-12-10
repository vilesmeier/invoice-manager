import { batches, invoices, projects, system } from '../api.js';
import {
  copyText,
  debounce,
  esc,
  fmtMoney,
  moneyText,
  parseHash,
  sumCents,
  toast,
} from '../util.js';
import {
  errorState,
  filterChip,
  icon,
  pageHeader,
  skeletonRows,
  statCard,
  statusBadge,
} from '../ui.js';

const PAGE_SIZES = [10, 20, 50];

const RECOGNITION_FILTERS = [
  { value: '', label: '全部识别状态' },
  { value: 'needs_review', label: '待核对' },
  { value: 'confirmed', label: '已确认' },
  { value: 'failed', label: '识别失败' },
  { value: 'pending,recognizing', label: '处理中' },
];

const REIMBURSEMENT_FILTERS = [
  { value: '', label: '全部报销状态' },
  { value: 'unreimbursed', label: '未报销' },
  { value: 'reimbursed', label: '已报销（待到账）' },
  { value: 'received', label: '已到账' },
  { value: 'reimbursed,received', label: '已登记（含到账）' },
];

const QUICK_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'review', label: '待核对' },
  { key: 'confirmed', label: '已确认' },
  { key: 'pending', label: '待到账' },
  { key: 'received', label: '已到账' },
  { key: 'failed', label: '识别失败' },
];

const PROJECT_STATUS_LABELS = { active: '进行中', archived: '已归档' };

function emptyFilters() {
  return {
    q: '',
    projectId: '',
    reimbursementStatus: '',
    recognitionStatus: '',
    issueDateFrom: '',
    issueDateTo: '',
    page: 1,
    pageSize: 20,
    moreOpen: false,
  };
}

function stateKey(ctx, scope) {
  return `pj:${ctx.meta.workspace.id}:inbox:${scope}`;
}

function loadState(ctx, scope) {
  const fallback = emptyFilters();
  try {
    const raw = sessionStorage.getItem(stateKey(ctx, scope));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return {
      ...fallback,
      ...parsed,
      page: Number(parsed.page) || 1,
      pageSize: PAGE_SIZES.includes(Number(parsed.pageSize)) ? Number(parsed.pageSize) : 20,
    };
  } catch {
    return fallback;
  }
}

function saveState(ctx, scope, state) {
  try {
    sessionStorage.setItem(
      stateKey(ctx, scope),
      JSON.stringify({
        q: state.q,
        projectId: state.projectId,
        reimbursementStatus: state.reimbursementStatus,
        recognitionStatus: state.recognitionStatus,
        issueDateFrom: state.issueDateFrom,
        issueDateTo: state.issueDateTo,
        page: state.page,
        pageSize: state.pageSize,
        moreOpen: state.moreOpen,
      }),
    );
  } catch {
    // 隐私模式下忽略持久化失败
  }
}

function quickKey(state) {
  if (!state.recognitionStatus && !state.reimbursementStatus) return 'all';
  if (state.recognitionStatus === 'needs_review' && !state.reimbursementStatus) return 'review';
  if (state.recognitionStatus === 'confirmed' && !state.reimbursementStatus) return 'confirmed';
  if (state.recognitionStatus === 'confirmed' && state.reimbursementStatus === 'reimbursed') return 'pending';
  if (state.recognitionStatus === 'confirmed' && state.reimbursementStatus === 'received') return 'received';
  if (state.recognitionStatus === 'failed' && !state.reimbursementStatus) return 'failed';
  return '';
}

function recognitionLabel(value) {
  return RECOGNITION_FILTERS.find((option) => option.value === value)?.label ?? value;
}

function reimbursementLabel(value) {
  return REIMBURSEMENT_FILTERS.find((option) => option.value === value)?.label ?? value;
}

function amountValue(cents) {
  return cents === null || cents === undefined ? '—' : moneyText(cents);
}

function invoiceNumberHtml(item) {
  return item.invoiceNumber
    ? `<span class="ticket-number-wrap"><span class="ticket-no">${esc(
        item.invoiceNumber,
      )}</span><button class="ticket-copy" type="button" data-copy-number="${esc(
        item.invoiceNumber,
      )}" aria-label="复制票号 ${esc(item.invoiceNumber)}" title="复制票号">${icon(
        'copy',
        11,
      )}</button></span>`
    : `<span class="ticket-no is-empty">未识别票号</span>`;
}

function statusLine(item) {
  return `${item.invoiceTypeLabel}${item.invoiceCode ? ` · ${esc(item.invoiceCode)}` : ''}`;
}

function pageNumbers(current, total) {
  if (total <= 5) return Array.from({ length: total }, (_, index) => index + 1);
  const first = Math.max(1, Math.min(current - 2, total - 4));
  return Array.from({ length: 5 }, (_, index) => first + index);
}

export async function renderInbox(view, ctx, options = {}) {
  const lockedProjectId = options.lockedProjectId ?? null;
  const projectMode = Boolean(options.projectMode);
  const isAdmin = ctx.me.user.role === 'admin';
  const scope = lockedProjectId ?? 'all';
  const state = {
    ...loadState(ctx, scope),
    selected: new Map(),
    items: [],
    total: 0,
    pages: 1,
    loadSeq: 0,
    pollTimer: null,
    uploads: [],
    uploading: false,
    bulkProject: '',
    bulkOpen: false,
    projectInfo: null,
    projectList: [],
    summary: null,
    batchItems: [],
  };
  if (lockedProjectId) state.projectId = lockedProjectId;
  state.moreOpen = Boolean(state.moreOpen);

  let projectInfo = null;
  if (projectMode) {
    try {
      projectInfo = await projects.detail(lockedProjectId);
    } catch (error) {
      view.innerHTML = `<div class="standalone-state">
        <div class="empty-icon danger">${icon('alert-circle', 24)}</div>
        <h1>无法打开这个项目</h1>
        <p>${esc(error.message)}</p>
        <div class="state-actions"><a class="btn" href="#/projects">${icon('arrow-left', 15)}返回项目列表</a></div>
      </div>`;
      return;
    }
    state.projectInfo = projectInfo;
    if (projectInfo.project.status === 'archived') {
      // 归档项目仍然可以查看与导出，但不显示创建批次入口。
    }
  }
  try {
    const projectPayload = await projects.list(true);
    state.projectList = projectPayload.items;
  } catch {
    state.projectList = [];
  }

  const activeProjects = state.projectList.filter((project) => project.status === 'active');
  const allProjects = state.projectList;
  const projectOptions = allProjects
    .map(
      (project) =>
        `<option value="${esc(project.id)}" ${state.projectId === project.id ? 'selected' : ''}>${esc(
          project.name,
        )}${project.status === 'archived' ? '（已归档）' : ''}</option>`,
    )
    .join('');
  const assignProjectOptions = activeProjects
    .map((project) => `<option value="${esc(project.id)}">${esc(project.name)}</option>`)
    .join('');

  const detailFrom = projectMode ? `project:${lockedProjectId}` : 'inbox';
  const detailHref = (id) => `#/invoices/${esc(id)}?from=${encodeURIComponent(detailFrom)}`;
  const meta = ctx.meta;

  const headActions = `
    <button class="btn" type="button" id="export-csv" title="导出当前筛选的全部票据">${icon('download', 15)}导出 CSV</button>
    ${
      projectMode
        ? isAdmin && projectInfo.project.status === 'active'
          ? `<button class="btn" type="button" id="archive-project">${icon('folder', 15)}归档项目</button>`
          : ''
        : `<button class="btn btn-primary" type="button" data-upload-trigger>${icon('upload', 15)}上传发票</button>`
    }
  `;

  const projectTitle = projectMode ? esc(projectInfo.project.name) : '台账';
  const projectDescription = projectMode
    ? `${
        projectInfo.project.code ? `<span class="mono">${esc(projectInfo.project.code)}</span> · ` : ''
      }${projectInfo.project.status === 'archived' ? '已归档项目 · ' : ''}仅已确认发票计入汇总；归类和报销状态均来自服务端。`
    : '收件箱与全部票据。先核对票面，再归类、报销与到账；所有金额按分对齐。';

  const projectHeaderBadge = projectMode
    ? statusBadge(
        projectInfo.project.status,
        PROJECT_STATUS_LABELS[projectInfo.project.status] ?? projectInfo.project.status,
      )
    : '';

  view.innerHTML = `
    <div class="page ledger-page">
      ${pageHeader({
        eyebrow: projectMode ? '项目 · 台账' : '工作台 · 台账',
        title: `${projectTitle}${projectMode ? ` ${projectHeaderBadge}` : ''}`,
        description: projectDescription,
        back: projectMode ? { href: '#/projects', label: '返回项目列表' } : null,
        actions: headActions,
      })}

      ${
        projectMode
          ? ''
          : `<section class="capture-card" id="capture-card" aria-labelledby="capture-title">
              <div class="capture-icon">${icon('upload', 21)}</div>
              <div class="capture-copy">
                <h2 id="capture-title">把新发票放进收件箱</h2>
                <p>拖入 PDF 或选择文件；识别完成后逐票核对，再归类到项目。</p>
                <div class="capture-limits">
                  <span>${icon('file', 11)}仅 PDF</span>
                  <span>${icon('paperclip', 11)}单文件不超过 ${esc(meta.limits.maxUploadMb)}MB</span>
                  <span>${icon('list-checks', 11)}单次最多 ${esc(meta.limits.maxFiles)} 个</span>
                  <span>${icon('file', 11)}不超过 ${esc(meta.limits.maxPages)} 页</span>
                </div>
              </div>
              <div class="capture-actions">
                <button class="btn btn-primary btn-lg" type="button" data-upload-trigger>
                  ${icon('upload', 16)}选择 PDF
                </button>
              </div>
              <input type="file" id="file-input" accept="application/pdf,.pdf" multiple hidden />
            </section>
            <div class="upload-results" id="upload-results" hidden></div>`
      }

      <div class="stat-grid ${projectMode ? 'stat-grid-4' : 'stat-grid-6'}" id="summary-grid" aria-label="${projectMode ? '项目金额汇总' : '台账概览'}">
        ${renderStatsSkeleton()}
      </div>

      <div class="filter-card">
        <div class="filter-main">
          <div class="search-box">
            ${icon('search', 16, 'search-icon')}
            <label class="sr-only" for="ledger-search">搜索票据</label>
            <input class="input" id="ledger-search" type="search" autocomplete="off"
              placeholder="搜索票号、销售方、购买方或备注" value="${esc(state.q)}" />
          </div>
          <div class="quick-filters" id="quick-filters" role="group" aria-label="快捷筛选"></div>
          <button class="filter-more" type="button" id="toggle-more" aria-expanded="${state.moreOpen}">
            ${icon('filter', 14)}更多筛选<span class="count" id="advanced-count" hidden></span>
            ${icon('chevron-down', 13, 'chev')}
          </button>
        </div>
        <div class="filter-panel" id="filter-panel" ${state.moreOpen ? '' : 'hidden'}>
          ${
            projectMode
              ? ''
              : `<div class="field">
                  <label for="filter-project">归属</label>
                  <select class="select" id="filter-project">
                    <option value="">全部（含收件箱）</option>
                    <option value="inbox" ${state.projectId === 'inbox' ? 'selected' : ''}>仅收件箱</option>
                    ${projectOptions}
                  </select>
                </div>`
          }
          <div class="field">
            <label for="filter-reimbursement">报销状态</label>
            <select class="select" id="filter-reimbursement">
              ${REIMBURSEMENT_FILTERS.map(
                (option) =>
                  `<option value="${option.value}" ${
                    state.reimbursementStatus === option.value ? 'selected' : ''
                  }>${option.label}</option>`,
              ).join('')}
            </select>
          </div>
          <div class="field">
            <label for="filter-recognition">识别状态</label>
            <select class="select" id="filter-recognition">
              ${RECOGNITION_FILTERS.map(
                (option) =>
                  `<option value="${option.value}" ${
                    state.recognitionStatus === option.value ? 'selected' : ''
                  }>${option.label}</option>`,
              ).join('')}
            </select>
          </div>
          <div class="field">
            <label for="filter-date-from">开票日期从</label>
            <input class="input" id="filter-date-from" type="date" value="${esc(state.issueDateFrom)}" />
          </div>
          <div class="field">
            <label for="filter-date-to">至</label>
            <input class="input" id="filter-date-to" type="date" value="${esc(state.issueDateTo)}" />
          </div>
        </div>
        <div class="active-filters" id="active-filters" hidden></div>
      </div>

      ${
        projectMode
          ? `<div class="summary-split">
              <div class="summary-batches">
                <div class="panel-head">
                  <h2>报销批次</h2>
                  <span class="status status-neutral"><span class="status-dot"></span><span id="batch-count">0 个</span></span>
                  <span class="spacer"></span>
                  <a class="btn btn-sm" href="#/batches">全部批次${icon('arrow-right', 12)}</a>
                </div>
                <div class="batch-mini-list" id="batch-mini-list"></div>
              </div>
              <div class="summary-batches">
                <div class="panel-head"><h2>口径与定位</h2></div>
                <div class="panel-body" style="display:flex;flex-direction:column;gap:8px">
                  <p class="small muted" style="margin:0;line-height:1.6">项目汇总只统计已确认发票。点击上方金额卡片，下方台账会切换到对应报销状态的票据。</p>
                  <p class="small muted" style="margin:0;line-height:1.6">票面、登记报销、待到账、实际到账四项口径与批次详情和导出共用同一套金额规则。</p>
                </div>
              </div>
            </div>`
          : ''
      }

      <section class="list-panel" aria-labelledby="list-title">
        <div class="list-toolbar">
          <div class="list-title">
            <strong id="list-title">票据清单</strong>
            <span id="list-total-label">—</span>
          </div>
          <div class="list-tools">
            <span class="list-count" id="list-page-label">第 1 / 1 页</span>
            <span class="nowrap">·</span>
            <span>勾选后可批量处理</span>
          </div>
        </div>

        <div class="desktop-table">
          <div class="table-wrap">
            <table class="table ledger-table">
              <caption class="sr-only">发票台账，可勾选后批量归类或创建报销批次</caption>
              <thead>
                <tr>
                  <th class="checkbox-cell"><input class="checkbox" type="checkbox" id="select-all" aria-label="选择本页全部票据" /></th>
                  <th>票号 / 票种</th>
                  <th>开票日期</th>
                  <th>销售方</th>
                  <th class="num">价税合计</th>
                  <th>报销状态</th>
                  <th>识别状态</th>
                  <th class="col-project">项目</th>
                  <th class="actions">操作</th>
                </tr>
              </thead>
              <tbody id="invoice-rows">${skeletonRows(6, 9)}</tbody>
            </table>
          </div>
        </div>
        <div class="mobile-invoice-list" id="mobile-invoices"></div>

        <div class="pagination">
          <span class="pagination-info" id="pagination-info">正在读取票据…</span>
          <div class="pagination-controls">
            <button class="page-btn" type="button" id="prev-page" aria-label="上一页" disabled>${icon('chevron-left', 13)}</button>
            <span id="page-buttons" class="pagination-controls"></span>
            <button class="page-btn" type="button" id="next-page" aria-label="下一页" disabled>${icon('chevron-right', 13)}</button>
            <label class="page-size">每页
              <select class="select" id="page-size" aria-label="每页数量">
                ${PAGE_SIZES.map(
                  (size) => `<option value="${size}" ${state.pageSize === size ? 'selected' : ''}>${size}</option>`,
                ).join('')}
              </select>
            </label>
          </div>
        </div>
      </section>
    </div>

    <div class="bulk-dock" id="bulk-dock" aria-live="polite">
      <div class="bulk-main">
        <div class="bulk-count">
          <strong id="bulk-count">已选 0 张</strong>
          <span id="bulk-sum">合计 ¥0.00</span>
        </div>
        <button class="bulk-toggle" type="button" id="bulk-toggle" aria-expanded="false">查看已选${icon('chevron-down', 11)}</button>
        <select class="select" id="bulk-project" aria-label="选择目标项目">
          <option value="">选择目标项目…</option>
          ${assignProjectOptions}
        </select>
        <button class="btn btn-primary" type="button" id="bulk-assign">归入项目</button>
        <button class="btn" type="button" id="bulk-clear-project">移出项目</button>
        ${
          projectMode && projectInfo.project.status === 'active'
            ? `<button class="btn" type="button" id="bulk-batch">${icon('wallet', 14)}创建报销批次</button>`
            : ''
        }
        <button class="icon-btn" type="button" id="bulk-close" aria-label="清除选择">${icon('close', 16)}</button>
      </div>
      <div class="bulk-selected" id="bulk-selected-list" hidden></div>
    </div>
  `;

  const $ = (selector) => view.querySelector(selector);
  const toastError = (error) => toast(error.message ?? '操作失败', 'error');

  function renderStatsSkeleton() {
    return Array.from({ length: projectMode ? 4 : 6 })
      .map(
        () => `<div class="stat skeleton-stat"><span class="skeleton" style="width:44%"></span>
          <div style="height:8px"></div><span class="skeleton" style="width:70%;height:17px"></span></div>`,
      )
      .join('');
  }

  function summaryCards(summary) {
    if (projectMode) {
      return [
        {
          label: '票面价税合计',
          value: moneyText(summary.totalCents),
          foot: `${summary.invoiceCount} 张已确认`,
          recognition: 'confirmed',
          reimbursement: '',
        },
        {
          label: '已登记报销',
          value: moneyText(summary.registeredCents),
          foot: `${summary.statusCounts.reimbursed + summary.statusCounts.received} 张已登记`,
          recognition: 'confirmed',
          reimbursement: 'reimbursed,received',
        },
        {
          label: '待到账',
          value: moneyText(summary.pendingArrivalCents),
          foot: `${summary.statusCounts.reimbursed} 张待到账`,
          tone: 'warn',
          recognition: 'confirmed',
          reimbursement: 'reimbursed',
        },
        {
          label: '实际到账',
          value: moneyText(summary.arrivedCents),
          foot: `${summary.statusCounts.received} 张已到账`,
          tone: 'success',
          recognition: 'confirmed',
          reimbursement: 'received',
        },
      ].map((item) => ({ ...item, action: true }));
    }
    return [
      {
        label: '待核对',
        value: `${summary.needsReviewCount} 张`,
        foot: '识别完成，等待人工确认',
        tone: summary.needsReviewCount ? 'warn' : '',
        recognition: 'needs_review',
        reimbursement: '',
        action: true,
      },
      {
        label: '已确认',
        value: `${summary.confirmedCount} 张`,
        foot: `收件箱还有 ${summary.inboxCount} 张`,
        recognition: 'confirmed',
        reimbursement: '',
        action: true,
      },
      {
        label: '票面价税合计',
        value: moneyText(summary.totalCents),
        foot: '仅统计已确认发票',
        recognition: 'confirmed',
        reimbursement: '',
        action: true,
      },
      {
        label: '已登记报销',
        value: moneyText(summary.registeredCents),
        foot: '已报销与已到账',
        recognition: 'confirmed',
        reimbursement: 'reimbursed,received',
        action: true,
      },
      {
        label: '待到账',
        value: moneyText(summary.pendingArrivalCents),
        foot: '登记报销减去实际到账',
        tone: 'warn',
        recognition: 'confirmed',
        reimbursement: 'reimbursed',
        action: true,
      },
      {
        label: '实际到账',
        value: moneyText(summary.arrivedCents),
        foot: '银行实际收到',
        tone: 'success',
        recognition: 'confirmed',
        reimbursement: 'received',
        action: true,
      },
    ];
  }

  function renderStats(summary) {
    const grid = $('#summary-grid');
    if (!summary) return;
    grid.innerHTML = summaryCards(summary)
      .map((card) =>
        `<button class="stat stat-action ${card.tone ? `stat-${card.tone}` : ''}" type="button"
          data-recognition="${esc(card.recognition)}" data-reimbursement="${esc(card.reimbursement)}">
          <div class="stat-label">${esc(card.label)}</div>
          <div class="stat-value ${card.tone ? `tone-${card.tone}` : ''}">${card.value}</div>
          <div class="stat-foot">${esc(card.foot)}</div>
          <span class="stat-jump">${icon('arrow-up-right', 13)}</span>
        </button>`,
      )
      .join('');
  }

  function renderQuickFilters() {
    const active = quickKey(state);
    $('#quick-filters').innerHTML = QUICK_FILTERS.map(
      (item) => `<button class="quick-chip ${active === item.key ? 'is-active' : ''}" type="button"
        data-quick="${item.key}" aria-pressed="${active === item.key}">${item.label}</button>`,
    ).join('');
  }

  function advancedCount() {
    let count = 0;
    if (!projectMode && state.projectId) count += 1;
    if (state.reimbursementStatus) count += 1;
    if (state.recognitionStatus) count += 1;
    if (state.issueDateFrom) count += 1;
    if (state.issueDateTo) count += 1;
    return count;
  }

  function renderActiveFilters() {
    const box = $('#active-filters');
    const chips = [];
    if (state.q) chips.push(filterChip(`搜索：${state.q}`, 'q'));
    if (!projectMode && state.projectId) {
      const project =
        state.projectId === 'inbox'
          ? { name: '仅收件箱' }
          : state.projectList.find((item) => item.id === state.projectId);
      chips.push(filterChip(`项目：${project?.name ?? state.projectId}`, 'projectId'));
    }
    if (state.reimbursementStatus) {
      chips.push(filterChip(`报销：${reimbursementLabel(state.reimbursementStatus)}`, 'reimbursementStatus'));
    }
    if (state.recognitionStatus) {
      chips.push(filterChip(`识别：${recognitionLabel(state.recognitionStatus)}`, 'recognitionStatus'));
    }
    if (state.issueDateFrom) chips.push(filterChip(`开票从 ${state.issueDateFrom}`, 'issueDateFrom'));
    if (state.issueDateTo) chips.push(filterChip(`开票至 ${state.issueDateTo}`, 'issueDateTo'));
    const count = advancedCount();
    const badge = $('#advanced-count');
    badge.hidden = count === 0;
    badge.textContent = String(count);
    $('#toggle-more').classList.toggle('is-open', state.moreOpen);
    $('#toggle-more').setAttribute('aria-expanded', String(state.moreOpen));
    $('#filter-panel').hidden = !state.moreOpen;
    if (!chips.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    box.hidden = false;
    box.innerHTML = `<span class="active-label">当前筛选</span>${chips.join(
      '',
    )}<button class="btn-link clear-filters" type="button" data-clear-filters>清空全部</button>`;
  }

  function syncFilterUI() {
    renderQuickFilters();
    renderActiveFilters();
    $('#ledger-search').value = state.q;
    $('#filter-reimbursement').value = state.reimbursementStatus;
    $('#filter-recognition').value = state.recognitionStatus;
    $('#filter-date-from').value = state.issueDateFrom;
    $('#filter-date-to').value = state.issueDateTo;
    if (!projectMode) $('#filter-project').value = state.projectId;
  }

  function currentFilters() {
    const params = {};
    if (state.q.trim()) params.q = state.q.trim();
    if (projectMode) params.projectId = lockedProjectId;
    else if (state.projectId) params.projectId = state.projectId;
    if (state.reimbursementStatus) params.reimbursementStatus = state.reimbursementStatus;
    if (state.recognitionStatus) params.recognitionStatus = state.recognitionStatus;
    if (state.issueDateFrom) params.issueDateFrom = state.issueDateFrom;
    if (state.issueDateTo) params.issueDateTo = state.issueDateTo;
    return params;
  }

  function emptyMarkup() {
    const filtersActive =
      state.q ||
      (!projectMode && state.projectId) ||
      state.reimbursementStatus ||
      state.recognitionStatus ||
      state.issueDateFrom ||
      state.issueDateTo;
    if (filtersActive) {
      return `<div class="empty-state">
        <div class="empty-icon">${icon('search', 22)}</div>
        <h3>没有符合条件的票据</h3>
        <p>当前筛选条件没有匹配结果。清除筛选可以回到全部票据。</p>
        <div class="empty-action"><button class="btn btn-sm" type="button" data-clear-filters>${icon('refresh', 14)}清空筛选</button></div>
      </div>`;
    }
    if (projectMode) {
      return `<div class="empty-state">
        <div class="empty-icon">${icon('receipt', 22)}</div>
        <h3>这个项目还没有票据</h3>
        <p>在台账中勾选发票并归入本项目，或先上传新发票完成核对。</p>
        <div class="empty-action"><a class="btn btn-sm" href="#/inbox">${icon('ledger', 14)}前往台账</a></div>
      </div>`;
    }
    return `<div class="empty-state">
      <div class="empty-icon">${icon('upload', 22)}</div>
      <h3>台账还是空的</h3>
      <p>上传第一张 PDF 发票，识别完成后就能在台账里核对、归类和登记报销。</p>
      <div class="empty-action"><button class="btn btn-primary btn-sm" type="button" data-upload-trigger>${icon('upload', 14)}上传发票</button></div>
    </div>`;
  }

  function renderListError(error) {
    const html = errorState({
      title: '票据列表没有加载成功',
      body: error.message,
      retryLabel: '重新加载',
      retry: 'data-list-retry',
    });
    $('#invoice-rows').innerHTML = `<tr><td colspan="9">${html}</td></tr>`;
    $('#mobile-invoices').innerHTML = html;
    $('#pagination-info').textContent = '加载失败';
    view.querySelector('[data-list-retry]')?.addEventListener('click', () => void load());
  }

  function renderTableRows() {
    const rows = state.items;
    if (!rows.length) {
      $('#invoice-rows').innerHTML = `<tr><td colspan="9">${emptyMarkup()}</td></tr>`;
      $('#mobile-invoices').innerHTML = emptyMarkup();
      bindEmptyActions();
      return;
    }
    $('#invoice-rows').innerHTML = rows
      .map((item) => {
        const selected = state.selected.has(item.id);
        return `<tr class="${selected ? 'is-selected' : ''}" data-row-id="${esc(item.id)}">
          <td class="checkbox-cell"><input class="checkbox row-check" type="checkbox" data-id="${esc(
            item.id,
          )}" ${selected ? 'checked' : ''} aria-label="选择票据 ${esc(item.invoiceNumber ?? '未识别')}" /></td>
          <td class="ticket-cell">
            <div>${invoiceNumberHtml(item)}</div>
            <div class="row-sub">${statusLine(item)}</div>
            ${item.recognitionStatus === 'failed' ? `<div class="row-sub tone-danger">${esc(item.recognitionError?.message ?? '识别失败')}</div>` : ''}
          </td>
          <td class="nowrap">${esc(item.issueDate ?? '—')}</td>
          <td class="seller-cell"><div title="${esc(item.sellerName ?? '')}">${esc(
            item.sellerName ?? '—',
          )}</div></td>
          <td class="num amount-cell">${amountValue(item.totalCents)}</td>
          <td>${statusBadge(item.reimbursementStatus, item.reimbursementStatusLabel)}${
            item.reimbursedAmountCents !== null && item.reimbursedAmountCents !== item.totalCents
              ? `<div class="row-sub num">${moneyText(item.reimbursedAmountCents)}</div>`
              : ''
          }</td>
          <td>${statusBadge(item.recognitionStatus, item.recognitionStatusLabel)}</td>
          <td class="project-cell" title="${esc(item.projectName ?? '收件箱')}">${
            item.projectName ? esc(item.projectName) : '<span class="muted">收件箱</span>'
          }</td>
          <td class="actions"><a class="row-open" href="${detailHref(item.id)}">${
            item.recognitionStatus === 'confirmed' ? '查看' : '核对'
          }${icon('arrow-right', 11)}</a></td>
        </tr>`;
      })
      .join('');

    $('#mobile-invoices').innerHTML = rows
      .map((item) => {
        const selected = state.selected.has(item.id);
        return `<article class="invoice-card ${selected ? 'is-selected' : ''}" data-card-id="${esc(item.id)}">
          <div class="invoice-card-top">
            <input class="checkbox invoice-card-check row-check" type="checkbox" data-id="${esc(
              item.id,
            )}" ${selected ? 'checked' : ''} aria-label="选择票据 ${esc(item.invoiceNumber ?? '未识别')}" />
            <div class="invoice-card-main">
              <div>${invoiceNumberHtml(item)}</div>
              <div class="invoice-card-meta">
                <span>${esc(item.issueDate ?? '开票日期未识别')}</span>
                <span class="dot"></span>
                <span class="seller">${esc(item.sellerName ?? '销售方未识别')}</span>
              </div>
              <div class="invoice-card-tags">
                ${statusBadge(item.reimbursementStatus, item.reimbursementStatusLabel)}
                ${statusBadge(item.recognitionStatus, item.recognitionStatusLabel)}
              </div>
            </div>
            <div class="invoice-card-amount">${amountValue(item.totalCents)}</div>
          </div>
          <div class="invoice-card-foot">
            <span class="project">${item.projectName ? esc(item.projectName) : '收件箱'}</span>
            <span>·</span>
            <span>${esc(item.invoiceTypeLabel)}</span>
            <a class="open" href="${detailHref(item.id)}">核对${icon('arrow-right', 11)}</a>
          </div>
        </article>`;
      })
      .join('');
    bindEmptyActions();
    bindCopyButtons();
  }

  function bindCopyButtons() {
    view.querySelectorAll('[data-copy-number]').forEach((button) => {
      if (button.dataset.bound === '1') return;
      button.dataset.bound = '1';
      button.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        try {
          await copyText(button.dataset.copyNumber);
          button.classList.add('is-done');
          toast('票号已复制');
          setTimeout(() => button.classList.remove('is-done'), 1400);
        } catch (error) {
          toast(error.message, 'error');
        }
      });
    });
  }

  function bindEmptyActions() {
    view.querySelectorAll('[data-clear-filters]').forEach((button) => {
      if (button.dataset.bound === '1') return;
      button.dataset.bound = '1';
      button.addEventListener('click', clearFilters);
    });
    view.querySelectorAll('[data-upload-trigger]').forEach((button) => {
      if (button.dataset.bound === '1') return;
      button.dataset.bound = '1';
      button.addEventListener('click', () => $('#file-input')?.click());
    });
  }

  function updatePagination() {
    const pages = Math.max(1, Math.ceil(state.total / state.pageSize));
    state.pages = pages;
    if (state.page > pages) state.page = pages;
    const from = state.total === 0 ? 0 : (state.page - 1) * state.pageSize + 1;
    const to = Math.min(state.page * state.pageSize, state.total);
    $('#pagination-info').textContent = `共 ${state.total} 张 · 当前 ${from}–${to}`;
    $('#list-total-label').textContent = `${state.total} 张`;
    $('#list-page-label').textContent = `第 ${state.page} / ${pages} 页`;
    $('#prev-page').disabled = state.page <= 1;
    $('#next-page').disabled = state.page >= pages;
    const buttons = pageNumbers(state.page, pages)
      .map(
        (page) =>
          `<button class="page-btn ${page === state.page ? 'is-current' : ''}" type="button" data-page="${page}"
            aria-label="第 ${page} 页" ${page === state.page ? 'aria-current="page"' : ''}>${page}</button>`,
      )
      .join('');
    $('#page-buttons').innerHTML = pages > 5 && state.page > 3 ? `…${buttons}` : buttons;
    const selectAll = $('#select-all');
    selectAll.checked =
      state.items.length > 0 && state.items.every((item) => state.selected.has(item.id));
    selectAll.indeterminate =
      !selectAll.checked && state.items.some((item) => state.selected.has(item.id));
    selectAll.disabled = state.items.length === 0;
  }

  function updateBulkDock() {
    const selected = [...state.selected.values()];
    const count = selected.length;
    const dock = $('#bulk-dock');
    dock.classList.toggle('is-visible', count > 0);
    $('#bulk-count').textContent = `已选 ${count} 张`;
    $('#bulk-sum').textContent = `合计 ${moneyText(sumCents(selected, (item) => item.totalCents))}`;
    $('#bulk-assign').textContent = count ? `归入项目 · ${count} 张` : '归入项目';
    $('#bulk-clear-project').textContent = count ? `移出项目 · ${count} 张` : '移出项目';
    const batchButton = $('#bulk-batch');
    if (batchButton) batchButton.innerHTML = `${icon('wallet', 14)}创建批次 · ${count} 张`;
    $('#bulk-assign').disabled = count === 0;
    $('#bulk-clear-project').disabled = count === 0;
    if (batchButton) batchButton.disabled = count === 0;
    $('#bulk-selected-list').hidden = !state.bulkOpen;
    if (state.bulkOpen) {
      $('#bulk-selected-list').innerHTML = selected.length
        ? selected
            .map(
              (item) => `<div class="bulk-selected-item">
                <span class="mono">${esc(item.invoiceNumber ?? '未识别票号')}</span>
                <span class="amount">${moneyText(item.totalCents)}</span>
                <button type="button" data-bulk-remove="${esc(item.id)}" aria-label="移出已选">${icon('close', 12)}</button>
              </div>`,
            )
            .join('')
        : '<span class="small muted">还没有选择票据</span>';
    }
    $('#bulk-toggle').setAttribute('aria-expanded', String(state.bulkOpen));
    $('#bulk-selected-list').querySelectorAll('[data-bulk-remove]').forEach((button) => {
      button.addEventListener('click', () => {
        state.selected.delete(button.dataset.bulkRemove);
        renderTableRows();
        updatePagination();
        updateBulkDock();
      });
    });
  }

  function selectItem(item, selected) {
    if (selected) state.selected.set(item.id, item);
    else state.selected.delete(item.id);
  }

  function renderBatchMini(items) {
    const box = $('#batch-mini-list');
    if (!box) return;
    const count = $('#batch-count');
    if (count) count.textContent = `${items.length} 个`;
    if (!items.length) {
      box.innerHTML = `<div class="batch-mini-empty">还没有批次。勾选下方的已确认、未报销发票后，用底部操作栏创建草稿。</div>`;
      return;
    }
    box.innerHTML = items
      .slice(0, 4)
      .map((batch) => {
        const amount = batch.status === 'draft' ? batch.summary.plannedTotalCents : batch.summary.registeredCents;
        return `<a class="batch-mini" href="#/batches/${esc(batch.id)}">
          <span class="batch-mini-main">
            <strong>${esc(batch.name)}</strong>
            <span>${esc(batch.statusLabel)} · ${batch.summary.invoiceCount} 张</span>
          </span>
          ${statusBadge(batch.status, batch.statusLabel)}
          <span class="batch-mini-amount">${moneyText(amount)}</span>
        </a>`;
      })
      .join('');
  }

  async function load({ silent = false } = {}) {
    const seq = ++state.loadSeq;
    clearTimeout(state.pollTimer);
    if (!silent) {
      $('#invoice-rows').innerHTML = skeletonRows(6, 9);
      $('#mobile-invoices').innerHTML = `<div class="empty-state empty-compact"><span class="spinner"></span><span class="small muted">正在读取票据…</span></div>`;
    }
    try {
      const params = {
        ...currentFilters(),
        page: String(state.page),
        pageSize: String(state.pageSize),
      };
      const [payload, summary, projectDetail, batchPayload] = await Promise.all([
        invoices.list(params),
        projectMode ? projects.detail(lockedProjectId) : system.summary(),
        projectMode ? projects.detail(lockedProjectId) : Promise.resolve(null),
        projectMode
          ? batches.list({ projectId: lockedProjectId }).catch(() => ({ items: [] }))
          : Promise.resolve(null),
      ]);
      if (seq !== state.loadSeq) return;
      state.items = payload.items;
      state.total = payload.total;
      for (const item of payload.items) {
        if (state.selected.has(item.id)) state.selected.set(item.id, item);
      }
      state.summary = projectMode ? projectDetail?.summary : summary;
      state.projectInfo = projectDetail ?? state.projectInfo;
      state.batchItems = batchPayload?.items ?? state.batchItems;
      const pages = Math.max(1, Math.ceil(state.total / state.pageSize));
      if (state.page > pages) {
        state.page = pages;
        saveState(ctx, scope, state);
        await load({ silent: true });
        return;
      }
      renderRowsAndMeta();
      const busy = payload.items.some(
        (item) => item.recognitionStatus === 'pending' || item.recognitionStatus === 'recognizing',
      );
      if (busy && view.isConnected) {
        state.pollTimer = setTimeout(() => void load({ silent: true }), 1500);
      }
      saveState(ctx, scope, state);
    } catch (error) {
      if (seq !== state.loadSeq) return;
      renderListError(error);
      if (!state.summary) $('#summary-grid').innerHTML = '';
    }
  }

  function renderRowsAndMeta() {
    renderStats(state.summary);
    renderBatchMini(state.batchItems);
    renderTableRows();
    updatePagination();
    updateBulkDock();
    bindRowEvents();
  }

  function bindRowEvents() {
    view.querySelectorAll('.row-check').forEach((checkbox) => {
      checkbox.addEventListener('change', () => {
        const item = state.items.find((entry) => entry.id === checkbox.dataset.id);
        if (!item) return;
        selectItem(item, checkbox.checked);
        const row = checkbox.closest('tr');
        row?.classList.toggle('is-selected', checkbox.checked);
        const card = checkbox.closest('.invoice-card');
        card?.classList.toggle('is-selected', checkbox.checked);
        updatePagination();
        updateBulkDock();
      });
    });
  }

  function setQuickFilter(key) {
    const config = {
      all: ['', ''],
      review: ['needs_review', ''],
      confirmed: ['confirmed', ''],
      pending: ['confirmed', 'reimbursed'],
      received: ['confirmed', 'received'],
      failed: ['failed', ''],
    }[key];
    if (!config) return;
    state.recognitionStatus = config[0];
    state.reimbursementStatus = config[1];
    state.page = 1;
    state.selected.clear();
    syncFilterUI();
    saveState(ctx, scope, state);
    void load();
  }

  function clearFilters() {
    const keepProject = projectMode;
    state.q = '';
    state.projectId = keepProject ? lockedProjectId : '';
    state.reimbursementStatus = '';
    state.recognitionStatus = '';
    state.issueDateFrom = '';
    state.issueDateTo = '';
    state.page = 1;
    state.selected.clear();
    state.bulkOpen = false;
    syncFilterUI();
    saveState(ctx, scope, state);
    void load();
  }

  function removeFilter(key) {
    if (key === 'q') state.q = '';
    else if (key === 'projectId') state.projectId = projectMode ? lockedProjectId : '';
    else state[key] = '';
    state.page = 1;
    state.selected.clear();
    syncFilterUI();
    saveState(ctx, scope, state);
    void load();
  }

  function applyMetricFilter(recognition, reimbursement) {
    state.recognitionStatus = recognition;
    state.reimbursementStatus = reimbursement;
    state.page = 1;
    state.selected.clear();
    syncFilterUI();
    saveState(ctx, scope, state);
    void load();
    document.getElementById('list-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ── 事件绑定 ──────────────────────────────────────────────────────── */

  $('#ledger-search').addEventListener(
    'input',
    debounce((event) => {
      state.q = event.target.value;
      state.page = 1;
      state.selected.clear();
      renderActiveFilters();
      saveState(ctx, scope, state);
      void load();
    }, 320),
  );

  $('#ledger-search').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      state.q = event.target.value;
      state.page = 1;
      state.selected.clear();
      syncFilterUI();
      saveState(ctx, scope, state);
      void load();
    }
  });

  $('#quick-filters').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-quick]');
    if (chip) setQuickFilter(chip.dataset.quick);
  });

  $('#toggle-more').addEventListener('click', () => {
    state.moreOpen = !state.moreOpen;
    $('#toggle-more').classList.toggle('is-open', state.moreOpen);
    $('#toggle-more').setAttribute('aria-expanded', String(state.moreOpen));
    $('#filter-panel').hidden = !state.moreOpen;
    saveState(ctx, scope, state);
  });

  if (!projectMode) {
    $('#filter-project').addEventListener('change', (event) => {
      state.projectId = event.target.value;
      state.page = 1;
      state.selected.clear();
      syncFilterUI();
      saveState(ctx, scope, state);
      void load();
    });
  }
  $('#filter-reimbursement').addEventListener('change', (event) => {
    state.reimbursementStatus = event.target.value;
    state.page = 1;
    state.selected.clear();
    syncFilterUI();
    saveState(ctx, scope, state);
    void load();
  });
  $('#filter-recognition').addEventListener('change', (event) => {
    state.recognitionStatus = event.target.value;
    state.page = 1;
    state.selected.clear();
    syncFilterUI();
    saveState(ctx, scope, state);
    void load();
  });
  $('#filter-date-from').addEventListener('change', (event) => {
    state.issueDateFrom = event.target.value;
    state.page = 1;
    state.selected.clear();
    renderActiveFilters();
    saveState(ctx, scope, state);
    void load();
  });
  $('#filter-date-to').addEventListener('change', (event) => {
    state.issueDateTo = event.target.value;
    state.page = 1;
    state.selected.clear();
    renderActiveFilters();
    saveState(ctx, scope, state);
    void load();
  });

  view.querySelector('.ledger-page').addEventListener('click', (event) => {
    const quick = event.target.closest('[data-quick]');
    if (quick) return;
    const remove = event.target.closest('[data-remove-filter]');
    if (remove) {
      removeFilter(remove.dataset.removeFilter);
      return;
    }
    if (event.target.closest('[data-clear-filters]')) {
      clearFilters();
      return;
    }
    const pageButton = event.target.closest('[data-page]');
    if (pageButton) {
      const page = Number(pageButton.dataset.page);
      if (page && page !== state.page) {
        state.page = page;
        saveState(ctx, scope, state);
        void load();
      }
      return;
    }
    const stat = event.target.closest('.stat-action');
    if (stat) {
      applyMetricFilter(stat.dataset.recognition ?? '', stat.dataset.reimbursement ?? '');
    }
  });

  $('#prev-page').addEventListener('click', () => {
    if (state.page <= 1) return;
    state.page -= 1;
    saveState(ctx, scope, state);
    void load();
  });
  $('#next-page').addEventListener('click', () => {
    if (state.page >= state.pages) return;
    state.page += 1;
    saveState(ctx, scope, state);
    void load();
  });
  $('#page-size').addEventListener('change', (event) => {
    state.pageSize = Number(event.target.value);
    state.page = 1;
    saveState(ctx, scope, state);
    void load();
  });
  $('#select-all').addEventListener('change', (event) => {
    const checked = event.target.checked;
    for (const item of state.items) {
      if (checked) state.selected.set(item.id, item);
      else state.selected.delete(item.id);
    }
    renderTableRows();
    updatePagination();
    updateBulkDock();
    bindRowEvents();
    bindCopyButtons();
  });

  $('#export-csv').addEventListener('click', () => {
    window.location.href = invoices.exportUrl(currentFilters());
  });

  $('#bulk-close').addEventListener('click', () => {
    state.selected.clear();
    state.bulkOpen = false;
    renderTableRows();
    updatePagination();
    updateBulkDock();
    bindRowEvents();
  });
  $('#bulk-toggle').addEventListener('click', () => {
    state.bulkOpen = !state.bulkOpen;
    updateBulkDock();
  });
  $('#bulk-assign').addEventListener('click', async () => {
    const projectId = $('#bulk-project').value;
    if (!projectId) return toast('请先选择目标项目', 'error');
    if (!state.selected.size) return;
    const button = $('#bulk-assign');
    button.disabled = true;
    try {
      const result = await invoices.assignProject([...state.selected.keys()], projectId);
      toast(`已归入项目 ${result.changed} 张发票`);
      state.selected.clear();
      state.bulkOpen = false;
      await load({ silent: true });
    } catch (error) {
      toastError(error);
      button.disabled = false;
    }
  });
  $('#bulk-clear-project').addEventListener('click', async () => {
    if (!state.selected.size) return;
    const button = $('#bulk-clear-project');
    button.disabled = true;
    try {
      const result = await invoices.assignProject([...state.selected.keys()], null);
      toast(`已移出项目 ${result.changed} 张`);
      state.selected.clear();
      state.bulkOpen = false;
      await load({ silent: true });
    } catch (error) {
      toastError(error);
      button.disabled = false;
    }
  });

  const bulkBatch = $('#bulk-batch');
  if (bulkBatch) {
    bulkBatch.addEventListener('click', async () => {
      if (!state.selected.size) return;
      bulkBatch.disabled = true;
      try {
        const created = await batches.create({
          projectId: lockedProjectId,
          invoiceIds: [...state.selected.keys()],
        });
        toast('已创建草稿批次');
        state.selected.clear();
        location.hash = `#/batches/${created.id}`;
      } catch (error) {
        const details = Array.isArray(error.details?.invoices)
          ? error.details.invoices
              .slice(0, 3)
              .map((item) => `${item.invoiceNumber ?? item.invoiceId}：${item.reason}`)
              .join('；')
          : '';
        toast(details ? `${error.message}：${details}` : error.message, 'error');
        bulkBatch.disabled = false;
      }
    });
  }

  const archiveButton = $('#archive-project');
  if (archiveButton) {
    archiveButton.addEventListener('click', async () => {
      const { confirmDialog } = await import('../ui.js');
      const ok = await confirmDialog({
        title: '归档这个项目？',
        body: `归档「${esc(projectInfo.project.name)}」后，不能再把新发票归入该项目。已有发票、批次和导出仍然保留。`,
        confirmLabel: '归档项目',
      });
      if (!ok) return;
      try {
        await projects.archive(lockedProjectId);
        toast('项目已归档');
        location.hash = '#/projects';
      } catch (error) {
        toastError(error);
      }
    });
  }

  /* ── 上传 ──────────────────────────────────────────────────────────── */

  function renderUploads() {
    const box = $('#upload-results');
    if (!box) return;
    if (!state.uploads.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    box.hidden = false;
    box.innerHTML = `<div class="upload-results-head">${icon('upload', 14)}本次上传
        <span class="spacer"></span>
        <button class="icon-btn" type="button" id="dismiss-uploads" aria-label="关闭上传结果">${icon('close', 15)}</button>
      </div>
      ${state.uploads
        .map((item) => {
          if (item.kind === 'fatal') {
            return `<div class="upload-result rejected"><strong>失败</strong><span class="file-name">${esc(
              item.message,
            )}</span></div>`;
          }
          if (item.kind === 'pending') {
            return `<div class="upload-result"><span class="spinner"></span><span class="file-name">${esc(
              item.fileName,
            )}</span></div>`;
          }
          const status = item.status;
          const label = status === 'accepted' ? '已收件' : status === 'duplicate' ? '重复文件' : '已拒绝';
          const link =
            status === 'accepted' && item.invoiceId
              ? `<a class="btn btn-sm" href="${detailHref(item.invoiceId)}">打开核对${icon('arrow-right', 11)}</a>`
              : status === 'duplicate' && item.existingInvoiceId
                ? `<a class="btn btn-sm" href="${detailHref(item.existingInvoiceId)}">查看已有</a>`
                : '';
          return `<div class="upload-result ${esc(status)}">
            <strong>${label}</strong>
            <span class="file-name" title="${esc(item.fileName ?? '')}">${esc(item.fileName ?? '')}</span>
            <span class="file-note">${esc(
              item.message ?? (item.pageCount ? `${item.pageCount} 页，正在识别` : ''),
            )}</span>
            ${link}
          </div>`;
        })
        .join('')}`;
    $('#dismiss-uploads')?.addEventListener('click', () => {
      state.uploads = [];
      renderUploads();
    });
  }

  async function uploadFiles(files) {
    if (state.uploading) return;
    const limits = ctx.meta.limits;
    const list = [...files];
    if (!list.length) return;
    if (list.length > limits.maxFiles) {
      toast(`一次最多上传 ${limits.maxFiles} 个文件`, 'error');
      return;
    }
    const invalid = list.find((file) => !/\.pdf$/i.test(file.name) || file.size > limits.maxUploadMb * 1024 * 1024);
    if (invalid) {
      toast(
        !/\.pdf$/i.test(invalid.name)
          ? `「${invalid.name}」不是 PDF`
          : `「${invalid.name}」超过 ${limits.maxUploadMb}MB`,
        'error',
      );
      return;
    }
    state.uploading = true;
    state.uploads = [{ kind: 'pending', fileName: `${list.length} 个文件正在上传并排队识别…` }];
    renderUploads();
    try {
      const result = await invoices.upload(list);
      state.uploads = result.results;
      renderUploads();
      if (result.accepted) toast(`已收件 ${result.accepted} 张，正在识别`);
      if (result.duplicates) toast(`有 ${result.duplicates} 个文件已存在，已跳过`, 'error');
      if (result.rejected) toast(`有 ${result.rejected} 个文件被拒绝`, 'error');
      await load({ silent: true });
    } catch (error) {
      state.uploads = [{ kind: 'fatal', message: error.message }];
      renderUploads();
      toast(error.message, 'error');
    } finally {
      state.uploading = false;
    }
  }

  const capture = $('#capture-card');
  const fileInput = $('#file-input');
  if (capture && fileInput) {
    capture.addEventListener('dragover', (event) => {
      event.preventDefault();
      capture.classList.add('is-dragover');
    });
    capture.addEventListener('dragleave', (event) => {
      if (!capture.contains(event.relatedTarget)) capture.classList.remove('is-dragover');
    });
    capture.addEventListener('drop', (event) => {
      event.preventDefault();
      capture.classList.remove('is-dragover');
      const files = [...(event.dataTransfer?.files ?? [])].filter((file) => /\.pdf$/i.test(file.name));
      if (!files.length) {
        toast('请拖入 PDF 文件', 'error');
        return;
      }
      void uploadFiles(files);
    });
    fileInput.addEventListener('change', () => {
      const files = [...fileInput.files];
      fileInput.value = '';
      if (files.length) void uploadFiles(files);
    });
    view.querySelectorAll('[data-upload-trigger]').forEach((button) => {
      if (button.dataset.bound === '1') return;
      button.dataset.bound = '1';
      button.addEventListener('click', () => fileInput.click());
    });
  }

  window.addEventListener(
    'hashchange',
    () => {
      clearTimeout(state.pollTimer);
      saveState(ctx, scope, state);
    },
    { once: true },
  );

  syncFilterUI();
  renderBatchMini(state.batchItems);
  renderUploads();
  updateBulkDock();
  await load();
}
