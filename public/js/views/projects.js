import { projects } from '../api.js';
import { esc, formatDate, moneyText, toast } from '../util.js';
import {
  confirmDialog,
  emptyState,
  errorState,
  icon,
  openFormDialog,
  pageHeader,
  statCard,
  statusBadge,
} from '../ui.js';

function summaryOf(project) {
  return (
    project.summary ?? {
      invoiceCount: 0,
      totalCents: 0,
      registeredCents: 0,
      pendingArrivalCents: 0,
      arrivedCents: 0,
      statusCounts: { unreimbursed: 0, reimbursed: 0, received: 0 },
    }
  );
}

function projectCard(project, isAdmin) {
  const summary = summaryOf(project);
  const statusLabel = project.status === 'archived' ? '已归档' : '进行中';
  return `<article class="project-card" data-project="${esc(project.id)}">
    <div class="project-card-head">
      <div class="project-card-title">
        <h2><a href="#/projects/${esc(project.id)}">${esc(project.name)}</a></h2>
        <div class="project-card-meta">
          ${project.code ? `<span class="project-code">${esc(project.code)}</span>` : '<span class="small muted">未设置项目编号</span>'}
        </div>
      </div>
      ${statusBadge(project.status, statusLabel)}
    </div>
    <div class="project-metrics">
      <div class="project-metric"><div class="k">票面价税合计</div><div class="v">${moneyText(
        summary.totalCents,
      )}</div></div>
      <div class="project-metric"><div class="k">已登记报销</div><div class="v">${moneyText(
        summary.registeredCents,
      )}</div></div>
      <div class="project-metric"><div class="k">待到账</div><div class="v tone-warn">${moneyText(
        summary.pendingArrivalCents,
      )}</div></div>
      <div class="project-metric"><div class="k">实际到账</div><div class="v tone-success">${moneyText(
        summary.arrivedCents,
      )}</div></div>
    </div>
    <div class="project-card-foot">
      <span class="meta">已确认 ${summary.invoiceCount} 张 · 未报销 ${summary.statusCounts.unreimbursed} · 待到账 ${summary.statusCounts.reimbursed} · 已到账 ${summary.statusCounts.received}</span>
      <div class="actions">
        <a class="btn btn-sm" href="#/batches?project=${encodeURIComponent(project.id)}">批次</a>
        <a class="btn btn-sm" href="#/projects/${esc(project.id)}">打开台账${icon('arrow-right', 12)}</a>
        ${
          isAdmin && project.status === 'active'
            ? `<button class="icon-btn archive-project" type="button" data-id="${esc(project.id)}"
                data-name="${esc(project.name)}" aria-label="归档项目 ${esc(project.name)}" title="归档项目">${icon(
                'folder',
                15,
              )}</button>`
            : ''
        }
      </div>
    </div>
  </article>`;
}

export async function renderProjects(view, ctx) {
  const isAdmin = ctx.me.user.role === 'admin';

  async function load() {
    view.innerHTML = `<div class="page"><div class="page-loading"><span class="spinner"></span>正在读取项目…</div></div>`;
    let payload;
    try {
      payload = await projects.list(true);
    } catch (error) {
      view.innerHTML = `<div class="page">${errorState({
        title: '项目列表没有加载成功',
        body: error.message,
        retry: 'data-projects-retry',
      })}</div>`;
      view.querySelector('[data-projects-retry]')?.addEventListener('click', () => void load());
      return;
    }

    const items = payload.items;
    const active = items.filter((project) => project.status === 'active');
    const archived = items.filter((project) => project.status === 'archived');
    const totals = active.reduce(
      (acc, project) => {
        const summary = summaryOf(project);
        acc.invoiceCount += summary.invoiceCount;
        acc.totalCents += summary.totalCents;
        acc.registeredCents += summary.registeredCents;
        acc.pendingArrivalCents += summary.pendingArrivalCents;
        acc.arrivedCents += summary.arrivedCents;
        return acc;
      },
      { invoiceCount: 0, totalCents: 0, registeredCents: 0, pendingArrivalCents: 0, arrivedCents: 0 },
    );

    view.innerHTML = `<div class="page projects-page">
      ${pageHeader({
        eyebrow: '工作台 · 项目',
        title: '项目',
        description: '按项目归集发票与批次。所有金额只统计已确认发票，票面、登记报销、待到账、实际到账四项口径与详情、批次和导出一致。',
        actions: `<button class="btn btn-primary" type="button" id="new-project">${icon('plus', 15)}新建项目</button>`,
      })}

      ${
        active.length
          ? `<div class="stat-grid" aria-label="进行中项目汇总">
              ${statCard({ label: '进行中项目', value: `${active.length} 个`, foot: `共 ${items.length} 个项目` })}
              ${statCard({ label: '已确认发票', value: `${totals.invoiceCount} 张`, foot: '分布在所有进行中项目' })}
              ${statCard({
                label: '票面价税合计',
                value: moneyText(totals.totalCents),
                foot: '进行中项目合计',
              })}
              ${statCard({
                label: '待到账',
                value: moneyText(totals.pendingArrivalCents),
                foot: `已登记 ${moneyText(totals.registeredCents)}`,
                tone: 'warn',
              })}
              ${statCard({
                label: '实际到账',
                value: moneyText(totals.arrivedCents),
                foot: '银行实际收到',
                tone: 'success',
              })}
            </div>
            <div class="section-heading">
              <div>
                <div class="section-title">进行中的项目</div>
                <div class="section-desc">点击卡片进入项目台账，汇总金额在详情页可以直接定位到对应票据。</div>
              </div>
            </div>
            <div class="project-grid">
              ${active.map((project) => projectCard(project, isAdmin)).join('')}
            </div>`
          : emptyState({
              iconName: 'folder',
              title: '还没有项目',
              body: '创建项目后，可以把已确认的发票归入项目，再按项目创建报销批次。',
              action: `<button class="btn btn-primary btn-sm" type="button" data-new-project>${icon('plus', 14)}新建项目</button>`,
            })
      }

      ${
        archived.length
          ? `<div class="section-heading">
              <div><div class="section-title">已归档</div><div class="section-desc">归档不影响已有票据、批次与导出，只是不能继续归类新发票。</div></div>
            </div>
            <div class="archived-list">
              ${archived
                .map((project) => {
                  const summary = summaryOf(project);
                  return `<div class="archived-row">
                    <span class="status status-neutral"><span class="status-dot"></span>已归档</span>
                    <a class="name" href="#/projects/${esc(project.id)}">${esc(project.name)}</a>
                    ${project.code ? `<span class="project-code">${esc(project.code)}</span>` : ''}
                    <span class="muted small">${summary.invoiceCount} 张 · ${formatDate(project.updatedAt)}</span>
                    <span class="amount">${moneyText(summary.totalCents)}</span>
                    <a class="btn btn-sm" href="#/projects/${esc(project.id)}">查看</a>
                  </div>`;
                })
                .join('')}
            </div>`
          : ''
      }
    </div>`;

    const openNewProject = () => {
      openFormDialog({
        title: '新建项目',
        description: '项目用于归集发票和报销批次；活动项目名称在同一工作空间内唯一。',
        submitLabel: '创建项目',
        body: `<div class="field"><label for="project-name">项目名称</label>
            <input class="input" id="project-name" name="name" maxlength="80" required placeholder="例如：2025 年 Q1 差旅报销" /></div>
          <div class="field"><label for="project-code">项目编号（可选）</label>
            <input class="input" id="project-code" name="code" maxlength="40" placeholder="例如：TRIP-2025-Q1" /></div>
          <div class="field"><label for="project-note">备注（可选）</label>
            <textarea class="textarea" id="project-note" name="note" maxlength="500" placeholder="给成员看的范围说明"></textarea></div>`,
        onSubmit: async ({ dialog }) => {
          await projects.create({
            name: dialog.querySelector('#project-name').value,
            code: dialog.querySelector('#project-code').value,
            note: dialog.querySelector('#project-note').value,
          });
          toast('项目已创建');
          await load();
        },
      });
    };

    document.getElementById('new-project')?.addEventListener('click', openNewProject);
    view.querySelectorAll('[data-new-project]').forEach((button) =>
      button.addEventListener('click', openNewProject),
    );

    view.querySelectorAll('.archive-project').forEach((button) => {
      button.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: '归档这个项目？',
          body: `归档「${esc(button.dataset.name)}」后，不能再把新发票归入该项目。已有发票、批次和导出仍然保留。`,
          confirmLabel: '归档项目',
        });
        if (!ok) return;
        try {
          await projects.archive(button.dataset.id);
          toast('项目已归档');
          await load();
        } catch (error) {
          toast(error.message, 'error');
        }
      });
    });
  }

  await load();
}
