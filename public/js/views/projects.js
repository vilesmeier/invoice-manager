import { projects } from '../api.js';
import { esc, moneyText, toast } from '../util.js';

export async function renderProjects(view, ctx) {
  const isAdmin = ctx.me.user.role === 'admin';
  const includeArchived = true;
  const payload = await projects.list(includeArchived).catch(() => ({ items: [] }));
  const items = payload.items;

  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">项目</h1>
        <p class="page-sub">按项目归集发票并查看报销进度；只有已确认发票计入汇总</p>
      </div>
      <button class="btn btn-primary" id="new-project">新建项目</button>
    </div>
    <div class="cards" id="project-cards">
      ${
        items.length
          ? items
              .map((project) => {
                const summary = project.summary ?? {
                  invoiceCount: 0,
                  totalCents: 0,
                  registeredCents: 0,
                  pendingArrivalCents: 0,
                  arrivedCents: 0,
                  statusCounts: { unreimbursed: 0, reimbursed: 0, received: 0 },
                };
                return `
                  <div class="panel" style="margin:0">
                    <div class="panel-head">
                      <h2><a href="#/projects/${esc(project.id)}" style="color:inherit">${esc(project.name)}</a></h2>
                      ${project.status === 'archived' ? '<span class="badge badge-muted">已归档</span>' : ''}
                      <span class="spacer"></span>
                      ${
                        isAdmin && project.status === 'active'
                          ? `<button class="btn btn-sm btn-ghost archive" data-id="${esc(project.id)}" data-name="${esc(
                              project.name,
                            )}">归档</button>`
                          : ''
                      }
                    </div>
                    <div class="panel-body">
                      <div class="muted small" style="margin-bottom:10px">
                        ${esc(project.code ?? '未设置编号')} · 已确认 ${summary.invoiceCount} 张 ·
                        未报销 ${summary.statusCounts.unreimbursed} · 待到账 ${summary.statusCounts.reimbursed} ·
                        已到账 ${summary.statusCounts.received}
                      </div>
                      <div class="reimburse-grid">
                        <div class="kv"><div class="k">票面价税合计</div><div class="v">${moneyText(summary.totalCents)}</div></div>
                        <div class="kv"><div class="k">已登记报销</div><div class="v">${moneyText(summary.registeredCents)}</div></div>
                        <div class="kv"><div class="k">待到账</div><div class="v">${moneyText(summary.pendingArrivalCents)}</div></div>
                        <div class="kv"><div class="k">实际到账</div><div class="v">${moneyText(summary.arrivedCents)}</div></div>
                      </div>
                      <div style="margin-top:12px">
                        <a class="btn btn-sm" href="#/projects/${esc(project.id)}">查看台账</a>
                      </div>
                    </div>
                  </div>`;
              })
              .join('')
          : `<div class="panel"><div class="empty"><h3>还没有项目</h3><p>新建项目后即可把发票归类</p></div></div>`
      }
    </div>
  `;

  view.querySelectorAll('.archive').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!confirm(`归档项目「${button.dataset.name}」后不可再归类新发票，确定？`)) return;
      try {
        await projects.archive(button.dataset.id);
        toast('项目已归档');
        await renderProjects(view, ctx);
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  });

  document.getElementById('new-project').addEventListener('click', () => {
    const dialog = document.createElement('dialog');
    dialog.innerHTML = `
      <form method="dialog">
        <div class="dialog-head"><h3>新建项目</h3></div>
        <div class="dialog-body">
          <div class="field"><label for="p-name">项目名称</label><input class="input" id="p-name" required maxlength="80" /></div>
          <div class="field"><label for="p-code">项目编号（可选）</label><input class="input" id="p-code" maxlength="40" /></div>
          <div class="field"><label for="p-note">备注（可选）</label><textarea class="textarea" id="p-note" maxlength="500"></textarea></div>
          <div id="p-error" class="form-error" hidden></div>
        </div>
        <div class="dialog-foot">
          <button class="btn" type="button" data-cancel>取消</button>
          <button class="btn btn-primary" type="submit">创建</button>
        </div>
      </form>`;
    document.body.appendChild(dialog);
    const close = () => {
      dialog.close();
      dialog.remove();
    };
    dialog.querySelector('[data-cancel]').addEventListener('click', close);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      close();
    });
    dialog.querySelector('form').addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await projects.create({
          name: dialog.querySelector('#p-name').value,
          code: dialog.querySelector('#p-code').value,
          note: dialog.querySelector('#p-note').value,
        });
        close();
        toast('项目已创建');
        await renderProjects(view, ctx);
      } catch (error) {
        const box = dialog.querySelector('#p-error');
        box.textContent = error.message;
        box.hidden = false;
      }
    });
    dialog.showModal();
    dialog.querySelector('#p-name').focus();
  });
}
