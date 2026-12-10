import { batches, projects } from '../api.js';
import { debounce, esc, formatDate, moneyText, parseHash, toast } from '../util.js';
import { emptyState, errorState, icon, pageHeader, statCard, statusBadge } from '../ui.js';

const FILTER_KEY = (ctx) => `pj:${ctx.meta.workspace.id}:batches:filter`;

function readFilter(ctx) {
  const params = parseHash().params;
  const fromQuery = {
    status: params.get('status') ?? '',
    projectId: params.get('project') ?? '',
    q: '',
  };
  if (fromQuery.status || fromQuery.projectId) return fromQuery;
  try {
    const raw = sessionStorage.getItem(FILTER_KEY(ctx));
    if (!raw) return { status: '', projectId: '', q: '' };
    return { status: '', projectId: '', q: '', ...JSON.parse(raw) };
  } catch {
    return { status: '', projectId: '', q: '' };
  }
}

function saveFilter(ctx, filter) {
  try {
    sessionStorage.setItem(FILTER_KEY(ctx), JSON.stringify(filter));
  } catch {
    // 忽略持久化失败
  }
}

function batchCard(batch) {
  const draft = batch.status === 'draft';
  const amount = draft ? batch.summary.plannedTotalCents : batch.summary.registeredCents;
  return `<article class="batch-card">
    <div class="batch-card-head">
      <div class="batch-card-title">
        <h2><a href="#/batches/${esc(batch.id)}">${esc(batch.name)}</a></h2>
        <div class="batch-meta">${esc(batch.projectName)} · ${
          draft ? '草稿可继续选票与调整金额' : `报销日期 ${esc(batch.reimbursementDate ?? '—')}`
        }</div>
      </div>
      ${statusBadge(batch.status, batch.statusLabel)}
    </div>
    <div class="project-metrics">
      <div class="project-metric"><div class="k">票面合计</div><div class="v">${moneyText(
        batch.summary.faceTotalCents,
      )}</div></div>
      <div class="project-metric"><div class="k">${draft ? '计划报销' : '登记报销'}</div><div class="v">${moneyText(
        amount,
      )}</div></div>
      <div class="project-metric"><div class="k">待到账</div><div class="v tone-warn">${moneyText(
        batch.summary.pendingArrivalCents,
      )}</div></div>
      <div class="project-metric"><div class="k">实际到账</div><div class="v tone-success">${moneyText(
        batch.summary.arrivedCents,
      )}</div></div>
    </div>
    <div class="batch-card-foot">
      <span class="batch-meta">${batch.summary.invoiceCount} 张发票${
        batch.registeredAt ? ` · 登记于 ${formatDate(batch.registeredAt)}` : ''
      }</span>
      <span class="spacer"></span>
      ${
        !draft
          ? `<a class="btn btn-sm btn-ghost" href="${batches.xlsxUrl(
              batch.id,
            )}" download title="导出 XLSX">${icon('download', 13)}XLSX</a>
             <a class="btn btn-sm btn-ghost" href="${batches.exportUrl(
               batch.id,
             )}" download title="下载财务交付包">${icon('download', 13)}交付包</a>`
          : ''
      }
      <a class="btn btn-sm open" href="#/batches/${esc(batch.id)}">${
        draft ? '继续编辑' : '查看批次'
      }${icon('arrow-right', 12)}</a>
    </div>
  </article>`;
}

export async function renderBatches(view, ctx) {
  const filter = readFilter(ctx);
  saveFilter(ctx, filter);
  let allItems = [];
  let projectList = [];
  let loading = true;
  let loadError = null;

  async function load() {
    loading = true;
    paint();
    try {
      const [batchPayload, projectPayload] = await Promise.all([
        batches.list(),
        projects.list(true),
      ]);
      allItems = batchPayload.items;
      projectList = projectPayload.items;
      loadError = null;
    } catch (error) {
      loadError = error;
    } finally {
      loading = false;
      paint();
    }
  }

  function filteredItems() {
    const q = filter.q.trim().toLowerCase();
    return allItems.filter((batch) => {
      if (filter.status && batch.status !== filter.status) return false;
      if (filter.projectId && batch.projectId !== filter.projectId) return false;
      if (q && !batch.name.toLowerCase().includes(q) && !batch.projectName.toLowerCase().includes(q))
        return false;
      return true;
    });
  }

  function paint() {
    const activeId = document.activeElement?.id;
    const selectionStart = document.activeElement?.selectionStart ?? null;
    const items = filteredItems();
    const draftCount = allItems.filter((batch) => batch.status === 'draft').length;
    const registeredCount = allItems.filter((batch) => batch.status === 'registered').length;
    const pendingCents = allItems.reduce((sum, batch) => sum + batch.summary.pendingArrivalCents, 0);
    const arrivedCents = allItems.reduce((sum, batch) => sum + batch.summary.arrivedCents, 0);

    view.innerHTML = `<div class="page batches-page">
      ${pageHeader({
        eyebrow: '工作台 · 报销',
        title: '报销批次',
        description: '把同一项目里已确认、未报销的发票组成批次：草稿核对金额，登记后锁定清单，再按实际到账分配并导出交付。',
        actions: `<a class="btn btn-primary" href="#/projects">${icon('folder', 15)}从项目选票</a>`,
      })}

      ${
        loading
          ? `<div class="page-loading"><span class="spinner"></span>正在读取批次…</div>`
          : loadError
            ? errorState({
                title: '报销批次没有加载成功',
                body: loadError.message,
                retry: 'data-batch-retry',
              })
            : `${
                allItems.length
                  ? `<div class="stat-grid" aria-label="批次汇总">
                      ${statCard({ label: '草稿批次', value: `${draftCount} 个`, foot: '可继续选票与调整金额' })}
                      ${statCard({ label: '已登记批次', value: `${registeredCount} 个`, foot: '清单锁定，可登记到账与导出' })}
                      ${statCard({ label: '待到账合计', value: moneyText(pendingCents), foot: '所有批次', tone: 'warn' })}
                      ${statCard({ label: '实际到账合计', value: moneyText(arrivedCents), foot: '所有批次', tone: 'success' })}
                    </div>`
                  : ''
              }

              <div class="batch-filters">
                <div class="batch-tabs" role="group" aria-label="按批次状态筛选">
                  ${[
                    ['', '全部', allItems.length],
                    ['draft', '草稿', draftCount],
                    ['registered', '已登记', registeredCount],
                  ]
                    .map(
                      ([value, label, count]) => `<button class="batch-tab ${
                        filter.status === value ? 'is-active' : ''
                      }" type="button" data-status="${esc(value)}" aria-pressed="${
                        filter.status === value
                      }">${label}<span class="n">${count}</span></button>`,
                    )
                    .join('')}
                </div>
                <div class="batch-filter-tools">
                  <div class="search-box">
                    ${icon('search', 15, 'search-icon')}
                    <label class="sr-only" for="batch-search">搜索批次</label>
                    <input class="input" id="batch-search" type="search" placeholder="搜索批次或项目"
                      value="${esc(filter.q)}" autocomplete="off" />
                  </div>
                  <label class="sr-only" for="batch-project-filter">按项目筛选</label>
                  <select class="select" id="batch-project-filter">
                    <option value="">全部项目</option>
                    ${projectList
                      .map(
                        (project) =>
                          `<option value="${esc(project.id)}" ${
                            filter.projectId === project.id ? 'selected' : ''
                          }>${esc(project.name)}</option>`,
                      )
                      .join('')}
                  </select>
                </div>
              </div>

              ${
                items.length
                  ? `<div class="batch-grid">${items.map(batchCard).join('')}</div>`
                  : allItems.length
                    ? emptyState({
                        iconName: 'wallet',
                        title: '没有匹配的批次',
                        body: '换一个状态、项目或关键词，或者回到项目台账勾选发票创建草稿。',
                        action: `<button class="btn btn-sm" type="button" data-reset-batch-filter>${icon(
                          'refresh',
                          14,
                        )}清空筛选</button>`,
                      })
                    : emptyState({
                        iconName: 'wallet',
                        title: '还没有报销批次',
                        body: '打开项目台账，勾选同一项目中已确认、未报销的发票，再从底部操作栏创建草稿批次。',
                        action: `<a class="btn btn-primary btn-sm" href="#/projects">${icon(
                          'folder',
                          14,
                        )}选择项目</a>`,
                      })
              }`
      }
    </div>`;

    if (loading) return;

    const retry = view.querySelector('[data-batch-retry]');
    if (retry) retry.addEventListener('click', () => void load());

    view.querySelectorAll('[data-status]').forEach((button) => {
      button.addEventListener('click', () => {
        filter.status = button.dataset.status;
        saveFilter(ctx, filter);
        paint();
      });
    });

    view.querySelector('#batch-search')?.addEventListener(
      'input',
      debounce((event) => {
        filter.q = event.target.value;
        saveFilter(ctx, filter);
        paint();
      }, 240),
    );

    view.querySelector('#batch-project-filter')?.addEventListener('change', (event) => {
      filter.projectId = event.target.value;
      saveFilter(ctx, filter);
      paint();
    });

    view.querySelector('[data-reset-batch-filter]')?.addEventListener('click', () => {
      filter.status = '';
      filter.projectId = '';
      filter.q = '';
      saveFilter(ctx, filter);
      paint();
    });

    if (activeId === 'batch-search') {
      const search = view.querySelector('#batch-search');
      if (search) {
        search.focus();
        if (selectionStart !== null) search.setSelectionRange(selectionStart, selectionStart);
      }
    }
  }

  await load();
}
