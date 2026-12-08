import { batches, invoices, projects, system } from '../api.js';
import { badge, debounce, esc, fmtMoney, moneyText, toast } from '../util.js';

const RECOGNITION_OPTIONS = [
  { value: '', label: '全部识别状态' },
  { value: 'needs_review', label: '待核对' },
  { value: 'confirmed', label: '已确认' },
  { value: 'failed', label: '识别失败' },
  { value: 'pending,recognizing', label: '处理中' },
];

const REIMBURSEMENT_OPTIONS = [
  { value: '', label: '全部报销状态' },
  { value: 'unreimbursed', label: '未报销' },
  { value: 'reimbursed', label: '已报销（待到账）' },
  { value: 'received', label: '已到账' },
];

export async function renderInbox(view, ctx, options = {}) {
  const lockedProjectId = options.lockedProjectId ?? null;
  const projectMode = Boolean(options.projectMode);
  const isAdmin = ctx.me.user.role === 'admin';

  let projectInfo = null;
  if (lockedProjectId) {
    projectInfo = await projects.detail(lockedProjectId).catch(() => null);
    if (!projectInfo) {
      view.innerHTML = '<div class="banner banner-error"><div><strong>项目不存在</strong>请返回项目列表</div></div>';
      return;
    }
  }

  const projectList = (await projects.list(true)).items;
  const state = {
    page: 1,
    pageSize: 50,
    q: '',
    projectId: lockedProjectId ?? '',
    reimbursementStatus: '',
    recognitionStatus: '',
    issueDateFrom: '',
    issueDateTo: '',
    selected: new Set(),
    total: 0,
    items: [],
    pollTimer: null,
  };

  const projectOptions = projectList
    .filter((project) => project.status === 'active')
    .map((project) => `<option value="${esc(project.id)}">${esc(project.name)}</option>`)
    .join('');

  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">${projectMode ? esc(projectInfo.project.name) : '台账'}</h1>
        <p class="page-sub">
          ${
            projectMode
              ? `${
                  projectInfo.project.status === 'archived' ? '已归档项目 · ' : ''
                }仅统计已确认发票；<a href="#/projects">返回项目列表</a>`
              : '收件箱与全部票据 · 上传后先识别，再人工核对确认'
          }
        </p>
      </div>
      <div style="display:flex;gap:8px">
        ${
          projectMode && isAdmin && projectInfo.project.status === 'active'
            ? '<button class="btn" id="archive-project">归档项目</button>'
            : ''
        }
        <button class="btn" id="export-csv">导出当前筛选 CSV</button>
      </div>
    </div>

    <div class="cards" id="metrics"></div>

    ${projectMode ? '<div class="panel" id="batches-panel"></div>' : ''}

    ${
      projectMode
        ? ''
        : `<div class="panel">
            <div class="panel-body">
              <div class="dropzone" id="dropzone">
                <strong>拖入 PDF 发票，或点击选择文件</strong>
                <span>支持批量上传 · 单个不超过 ${ctx.meta.limits.maxUploadMb}MB · 最多 ${ctx.meta.limits.maxFiles} 个 · 不超过 ${ctx.meta.limits.maxPages} 页</span>
                <input type="file" id="file-input" accept="application/pdf,.pdf" multiple hidden />
              </div>
              <div class="upload-results" id="upload-results"></div>
            </div>
          </div>`
    }

    <div class="toolbar">
      <div class="field grow">
        <label>搜索</label>
        <input class="input" id="q" placeholder="票号 / 销方 / 购方 / 备注" />
      </div>
      ${
        projectMode
          ? ''
          : `<div class="field">
              <label>归属</label>
              <select class="select" id="project-filter">
                <option value="">全部（含收件箱）</option>
                <option value="inbox">仅收件箱</option>
                ${projectOptions}
              </select>
            </div>`
      }
      <div class="field">
        <label>报销状态</label>
        <select class="select" id="reimbursement-filter">
          ${REIMBURSEMENT_OPTIONS.map(
            (option) => `<option value="${option.value}">${option.label}</option>`,
          ).join('')}
        </select>
      </div>
      <div class="field">
        <label>识别状态</label>
        <select class="select" id="recognition-filter">
          ${RECOGNITION_OPTIONS.map((option) => `<option value="${option.value}">${option.label}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label>开票日期从</label>
        <input class="input" type="date" id="date-from" />
      </div>
      <div class="field">
        <label>至</label>
        <input class="input" type="date" id="date-to" />
      </div>
      <div class="toolbar-actions">
        <button class="btn btn-ghost" id="reset-filters">重置</button>
      </div>
    </div>

    <div class="panel">
      <div class="bulkbar" id="bulkbar">
        <strong id="selected-count">已选 0 张</strong>
        <select class="select" id="bulk-project" style="width:auto;min-width:160px">
          <option value="">选择项目…</option>
          ${projectOptions}
        </select>
        <button class="btn btn-sm btn-primary" id="bulk-assign">归入项目</button>
        <button class="btn btn-sm" id="bulk-clear-project">移出项目</button>
        ${projectMode ? '<button class="btn btn-sm btn-primary" id="bulk-batch">创建报销批次</button>' : ''}
        <span class="spacer"></span>
        <button class="btn btn-sm btn-ghost" id="bulk-cancel">取消选择</button>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th style="width:34px"><input type="checkbox" class="checkbox" id="select-all" /></th>
              <th>票号 / 票种</th>
              <th>开票日期</th>
              <th>销售方</th>
              <th class="num">价税合计</th>
              <th>报销</th>
              <th>识别</th>
              <th>项目</th>
              <th class="actions">操作</th>
            </tr>
          </thead>
          <tbody id="rows"></tbody>
        </table>
      </div>
      <div class="panel-foot">
        <span class="muted small" id="total-label">—</span>
        <span class="spacer"></span>
        <div class="pagination">
          <button class="btn btn-sm" id="prev-page">上一页</button>
          <span id="page-label">1 / 1</span>
          <button class="btn btn-sm" id="next-page">下一页</button>
        </div>
      </div>
    </div>
  `;

  const $ = (selector) => view.querySelector(selector);

  function renderMetrics(summary) {
    const cards = projectMode
      ? [
          ['已确认发票', `${summary.invoiceCount} 张`, ''],
          ['票面价税合计', moneyText(summary.totalCents), 'accent'],
          ['已登记报销', moneyText(summary.registeredCents), ''],
          ['待到账', moneyText(summary.pendingArrivalCents), 'amber'],
          ['实际到账', moneyText(summary.arrivedCents), 'green'],
        ]
      : [
          ['收件箱', `${summary.inboxCount} 张`, ''],
          ['待核对', `${summary.needsReviewCount} 张`, 'amber'],
          ['已确认', `${summary.confirmedCount} 张`, 'green'],
          ['票面价税合计', moneyText(summary.totalCents), 'accent'],
          ['已登记报销', moneyText(summary.registeredCents), ''],
          ['待到账', moneyText(summary.pendingArrivalCents), 'amber'],
          ['实际到账', moneyText(summary.arrivedCents), 'green'],
        ];
    $('#metrics').innerHTML = cards
      .map(
        ([label, value, tone]) => `
          <div class="metric ${tone}">
            <div class="metric-label">${esc(label)}</div>
            <div class="metric-value">${value}</div>
          </div>`,
      )
      .join('');
  }

  function renderBatchPanel(items) {
    const panel = $('#batches-panel');
    if (!panel) return;
    const rows = items
      .map((batch) => {
        const amount =
          batch.status === 'draft' ? batch.summary.plannedTotalCents : batch.summary.registeredCents;
        const date = batch.reimbursementDate ?? batch.registeredAt?.slice(0, 10) ?? '';
        return `<a class="batch-list-item" href="#/batches/${esc(batch.id)}">
          <div>
            <div class="batch-list-name">${esc(batch.name)} ${badge(batch.status, batch.statusLabel)}</div>
            <div class="small muted">${batch.summary.invoiceCount} 张 · ${batch.status === 'draft' ? '计划' : '已登记'} ${moneyText(amount)}${date ? ` · ${esc(date)}` : ''}</div>
          </div>
          <span class="batch-list-amount">${moneyText(amount)}</span>
        </a>`;
      })
      .join('');
    panel.innerHTML = `
      <div class="panel-head">
        <h2>报销批次</h2>
        <span class="spacer"></span>
        <span class="small muted">勾选下方已确认、未报销发票后创建</span>
      </div>
      <div class="panel-body">
        ${
          items.length
            ? `<div class="batch-list">${rows}</div>`
            : `<div class="empty"><h3>还没有报销批次</h3><p>在下方勾选同一项目的已确认、未报销发票，然后点「创建报销批次」。</p></div>`
        }
      </div>`;
  }

  function renderRows(payload) {
    state.items = payload.items;
    state.total = payload.total;
    const rows = payload.items;
    if (!rows.length) {
      $('#rows').innerHTML = `
        <tr><td colspan="9">
          <div class="empty">
            <h3>${state.total ? '没有符合条件的发票' : '还没有发票'}</h3>
            <p>${state.total ? '试试清空筛选条件' : '拖入 PDF 发票即可开始识别'}</p>
          </div>
        </td></tr>`;
    } else {
      $('#rows').innerHTML = rows
        .map((item) => {
          const selected = state.selected.has(item.id);
          const number = item.invoiceNumber
            ? `<span class="mono">${esc(item.invoiceNumber)}</span>`
            : '<span class="muted">（无票号）</span>';
          const typeLine = item.invoiceTypeLabel + (item.invoiceCode ? ` · ${esc(item.invoiceCode)}` : '');
          const reimburseAmount =
            item.reimbursedAmountCents === null ? '' : `<div class="row-sub">${moneyText(item.reimbursedAmountCents)}</div>`;
          const failedHint =
            item.recognitionStatus === 'failed'
              ? `<div class="row-sub" style="color:var(--accent)">${esc(item.recognitionError?.message ?? '识别失败')}</div>`
              : '';
          return `
            <tr class="${selected ? 'selected' : ''}" data-id="${esc(item.id)}">
              <td><input type="checkbox" class="checkbox row-check" data-id="${esc(item.id)}" ${selected ? 'checked' : ''} /></td>
              <td>
                <div class="row-title">${number}</div>
                <div class="row-sub">${esc(typeLine)}</div>
                ${failedHint}
              </td>
              <td>${esc(item.issueDate ?? '—')}</td>
              <td>${esc(item.sellerName ?? '—')}</td>
              <td class="num">${item.totalCents === null ? '—' : moneyText(item.totalCents)}</td>
              <td>${badge(item.reimbursementStatus, item.reimbursementStatusLabel)}${reimburseAmount}</td>
              <td>${badge(item.recognitionStatus, item.recognitionStatusLabel)}</td>
              <td>${item.projectName ? esc(item.projectName) : '<span class="muted">收件箱</span>'}</td>
              <td class="actions"><a class="btn btn-sm" href="#/invoices/${esc(item.id)}">查看</a></td>
            </tr>`;
        })
        .join('');
    }

    const pages = Math.max(1, Math.ceil(state.total / state.pageSize));
    $('#total-label').textContent = `共 ${state.total} 张 · 每页 ${state.pageSize} 张`;
    $('#page-label').textContent = `${state.page} / ${pages}`;
    $('#prev-page').disabled = state.page <= 1;
    $('#next-page').disabled = state.page >= pages;
    $('#select-all').checked = rows.length > 0 && rows.every((item) => state.selected.has(item.id));
    updateBulkbar();

    const busy = rows.some((item) => item.recognitionStatus === 'pending' || item.recognitionStatus === 'recognizing');
    clearTimeout(state.pollTimer);
    if (busy) state.pollTimer = setTimeout(() => void load({ silent: true }), 1200);
  }

  function updateBulkbar() {
    const count = state.selected.size;
    $('#bulkbar').classList.toggle('visible', count > 0);
    $('#selected-count').textContent = `已选 ${count} 张`;
  }

  function currentFilters() {
    const params = {};
    if (state.q) params.q = state.q;
    if (lockedProjectId) params.projectId = lockedProjectId;
    else if (state.projectId) params.projectId = state.projectId;
    if (state.reimbursementStatus) params.reimbursementStatus = state.reimbursementStatus;
    if (state.recognitionStatus) params.recognitionStatus = state.recognitionStatus;
    if (state.issueDateFrom) params.issueDateFrom = state.issueDateFrom;
    if (state.issueDateTo) params.issueDateTo = state.issueDateTo;
    return params;
  }

  async function load({ silent = false } = {}) {
    if (!silent) $('#rows').innerHTML = '<tr><td colspan="9"><div class="empty">加载中…</div></td></tr>';
    const params = { ...currentFilters(), page: String(state.page), pageSize: String(state.pageSize) };
    const payload = await invoices.list(params);
    renderRows(payload);
    if (projectMode) {
      const detail = await projects.detail(lockedProjectId);
      renderMetrics(detail.summary);
      const batchPayload = await batches
        .list({ projectId: lockedProjectId })
        .catch(() => ({ items: [] }));
      renderBatchPanel(batchPayload.items);
    } else {
      renderMetrics(await system.summary());
    }
  }

  function goPage(delta) {
    const pages = Math.max(1, Math.ceil(state.total / state.pageSize));
    const next = Math.min(pages, Math.max(1, state.page + delta));
    if (next === state.page) return;
    state.page = next;
    void load();
  }

  // ── 事件绑定 ───────────────────────────────────────────────
  $('#q').addEventListener(
    'input',
    debounce((event) => {
      state.q = event.target.value.trim();
      state.page = 1;
      void load();
    }),
  );
  if (!projectMode) {
    $('#project-filter').addEventListener('change', (event) => {
      state.projectId = event.target.value;
      state.page = 1;
      void load();
    });
  }
  $('#reimbursement-filter').addEventListener('change', (event) => {
    state.reimbursementStatus = event.target.value;
    state.page = 1;
    void load();
  });
  $('#recognition-filter').addEventListener('change', (event) => {
    state.recognitionStatus = event.target.value;
    state.page = 1;
    void load();
  });
  $('#date-from').addEventListener('change', (event) => {
    state.issueDateFrom = event.target.value;
    state.page = 1;
    void load();
  });
  $('#date-to').addEventListener('change', (event) => {
    state.issueDateTo = event.target.value;
    state.page = 1;
    void load();
  });
  $('#reset-filters').addEventListener('click', () => {
    state.q = '';
    state.projectId = lockedProjectId ?? '';
    state.reimbursementStatus = '';
    state.recognitionStatus = '';
    state.issueDateFrom = '';
    state.issueDateTo = '';
    state.page = 1;
    $('#q').value = '';
    if (!projectMode) $('#project-filter').value = lockedProjectId ?? '';
    $('#reimbursement-filter').value = '';
    $('#recognition-filter').value = '';
    $('#date-from').value = '';
    $('#date-to').value = '';
    void load();
  });
  $('#prev-page').addEventListener('click', () => goPage(-1));
  $('#next-page').addEventListener('click', () => goPage(1));
  $('#export-csv').addEventListener('click', () => {
    window.location.href = invoices.exportUrl(currentFilters());
  });

  $('#rows').addEventListener('change', (event) => {
    const checkbox = event.target.closest('.row-check');
    if (!checkbox) return;
    const id = checkbox.dataset.id;
    if (checkbox.checked) state.selected.add(id);
    else state.selected.delete(id);
    checkbox.closest('tr')?.classList.toggle('selected', checkbox.checked);
    updateBulkbar();
  });
  $('#select-all').addEventListener('change', (event) => {
    const checked = event.target.checked;
    state.items.forEach((item) => {
      if (checked) state.selected.add(item.id);
      else state.selected.delete(item.id);
    });
    void load({ silent: true });
  });
  $('#bulk-cancel').addEventListener('click', () => {
    state.selected.clear();
    void load({ silent: true });
  });
  $('#bulk-assign').addEventListener('click', async () => {
    const projectId = $('#bulk-project').value;
    if (!projectId) return toast('请先选择目标项目', 'error');
    if (!state.selected.size) return;
    try {
      const result = await invoices.assignProject([...state.selected], projectId);
      toast(`已归类 ${result.changed} 张发票`);
      state.selected.clear();
      await load({ silent: true });
    } catch (error) {
      toast(error.message, 'error');
    }
  });
  $('#bulk-clear-project').addEventListener('click', async () => {
    if (!state.selected.size) return;
    try {
      const result = await invoices.assignProject([...state.selected], null);
      toast(`已移出项目 ${result.changed} 张`);
      state.selected.clear();
      await load({ silent: true });
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  const bulkBatchButton = $('#bulk-batch');
  if (bulkBatchButton) {
    bulkBatchButton.addEventListener('click', async () => {
      if (!state.selected.size) return toast('请先勾选已确认、未报销发票', 'error');
      try {
        const batch = await batches.create({
          projectId: lockedProjectId,
          invoiceIds: [...state.selected],
        });
        toast('已创建报销草稿批次');
        state.selected.clear();
        location.hash = `#/batches/${batch.id}`;
      } catch (error) {
        const details = Array.isArray(error.details?.invoices)
          ? error.details.invoices
              .slice(0, 3)
              .map((item) => `${item.invoiceNumber ?? item.invoiceId}：${item.reason}`)
              .join('；')
          : '';
        toast(details ? `${error.message}：${details}` : error.message, 'error');
      }
    });
  }

  const archiveButton = $('#archive-project');
  if (archiveButton) {
    archiveButton.addEventListener('click', async () => {
      if (!confirm(`确定归档项目「${projectInfo.project.name}」？归档后不能再归类新发票。`)) return;
      try {
        await projects.archive(lockedProjectId);
        toast('项目已归档');
        location.hash = '#/projects';
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  }

  if (!projectMode) {
    const dropzone = $('#dropzone');
    const fileInput = $('#file-input');
    const resultsBox = $('#upload-results');
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('dragover', (event) => {
      event.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (event) => {
      event.preventDefault();
      dropzone.classList.remove('dragover');
      const files = [...(event.dataTransfer?.files ?? [])].filter((file) => /\.pdf$/i.test(file.name));
      if (!files.length) return toast('请拖入 PDF 文件', 'error');
      void uploadFiles(files);
    });
    fileInput.addEventListener('change', () => {
      const files = [...fileInput.files];
      fileInput.value = '';
      if (files.length) void uploadFiles(files);
    });

    async function uploadFiles(files) {
      resultsBox.innerHTML = `<div class="upload-result">正在上传 ${files.length} 个文件…</div>`;
      try {
        const result = await invoices.upload(files);
        resultsBox.innerHTML = result.results
          .map((item) => {
            const label =
              item.status === 'accepted' ? '已收件' : item.status === 'duplicate' ? '重复文件' : '已拒绝';
            return `<div class="upload-result ${item.status}">
              <strong>${esc(label)}</strong>
              <span>${esc(item.fileName)}</span>
              <span class="muted">${esc(item.message ?? (item.pageCount ? `${item.pageCount} 页` : ''))}</span>
            </div>`;
          })
          .join('');
        if (result.accepted) toast(`已收件 ${result.accepted} 张，正在识别`);
        if (result.duplicates) toast(`有 ${result.duplicates} 个文件已存在，已跳过`, 'error');
        await load({ silent: true });
      } catch (error) {
        resultsBox.innerHTML = `<div class="upload-result rejected">${esc(error.message)}</div>`;
        toast(error.message, 'error');
      }
    }
  }

  await load();
  window.addEventListener(
    'hashchange',
    () => clearTimeout(state.pollTimer),
    { once: true },
  );
}
