import { batches, invoices } from '../api.js';
import {
  badge,
  centsFromYuan,
  esc,
  formatDateTime,
  moneyText,
  toast,
  todayIso,
  yuanFromCents,
} from '../util.js';

const ACTION_LABELS = {
  created: '创建报销草稿',
  renamed: '修改批次名称',
  invoice_added: '加入发票',
  invoice_removed: '移除发票',
  amount_updated: '调整报销金额',
  registered: '登记报销',
};

function batchTotal(batch) {
  return batch.status === 'draft' ? batch.summary.plannedTotalCents : batch.summary.registeredCents;
}

function invoiceLabel(invoice) {
  return invoice.invoiceNumber
    ? `<span class="mono">${esc(invoice.invoiceNumber)}</span>`
    : '<span class="muted">（无票号）</span>';
}

function openRegisterDialog(batch, onDone) {
  const dialog = document.createElement('dialog');
  dialog.innerHTML = `
    <form method="dialog">
      <div class="dialog-head"><h3>登记报销</h3></div>
      <div class="dialog-body">
        <div class="field">
          <label for="batch-register-date">报销日期</label>
          <input class="input" id="batch-register-date" type="date" value="${esc(todayIso())}" />
        </div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>发票</th><th class="num">报销金额（元）</th></tr></thead>
            <tbody>
              ${batch.invoices
                .map(
                  (item) => `<tr>
                    <td>
                      <div class="row-title">${invoiceLabel(item.invoice)}</div>
                      <div class="row-sub">${esc(item.invoice.sellerName ?? '—')}</div>
                    </td>
                    <td class="num">
                      <input class="input batch-register-amount" data-invoice-id="${esc(item.invoiceId)}"
                        type="number" step="0.01" min="0" value="${yuanFromCents(item.amountCents)}" />
                    </td>
                  </tr>`,
                )
                .join('')}
            </tbody>
          </table>
        </div>
        <div class="batch-total-line">
          <span class="muted">合计</span>
          <strong id="batch-register-total">${moneyText(batch.summary.plannedTotalCents)}</strong>
        </div>
        <p class="small muted">登记时会重新校验每张发票；任意一张不符合条件，整批不会写入。</p>
        <div id="batch-register-error" class="form-error" hidden></div>
      </div>
      <div class="dialog-foot">
        <button class="btn" type="button" data-cancel>取消</button>
        <button class="btn btn-primary" type="submit">确认登记</button>
      </div>
    </form>`;

  document.body.appendChild(dialog);
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  const amountInputs = [...dialog.querySelectorAll('.batch-register-amount')];
  const totalEl = dialog.querySelector('#batch-register-total');
  const errorEl = dialog.querySelector('#batch-register-error');

  function currentItems() {
    return amountInputs.map((input) => ({
      invoiceId: input.dataset.invoiceId,
      amountCents: centsFromYuan(input.value, '报销金额'),
    }));
  }

  function updateTotal() {
    let total = 0;
    for (const input of amountInputs) {
      try {
        total += centsFromYuan(input.value, '报销金额') ?? 0;
      } catch {
        totalEl.textContent = '金额格式不正确';
        return;
      }
    }
    totalEl.textContent = moneyText(total);
  }

  amountInputs.forEach((input) => input.addEventListener('input', updateTotal));
  updateTotal();

  dialog.querySelector('[data-cancel]').addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  dialog.querySelector('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    errorEl.hidden = true;
    try {
      const items = currentItems();
      if (items.some((item) => item.amountCents === null)) {
        throw new Error('请填写每张发票的报销金额');
      }
      await batches.register(batch.id, {
        reimbursementDate: dialog.querySelector('#batch-register-date').value,
        items,
      });
      close();
      toast('批次已登记报销');
      await onDone();
    } catch (error) {
      const details = Array.isArray(error.details?.invoices)
        ? error.details.invoices
            .slice(0, 4)
            .map((item) => `${item.invoiceNumber ?? item.invoiceId}：${item.reason}`)
            .join('；')
        : '';
      errorEl.textContent = details ? `${error.message}：${details}` : error.message;
      errorEl.hidden = false;
    }
  });
  dialog.showModal();
}

export async function renderBatchDetail(view, ctx, batchId) {
  let batch;
  try {
    batch = await batches.detail(batchId);
  } catch (error) {
    view.innerHTML = `<div class="banner banner-error"><div><strong>无法打开报销批次</strong>${esc(
      error.message,
    )}</div></div>`;
    return;
  }

  const draft = batch.status === 'draft';
  let eligible = [];
  if (draft) {
    const available = await invoices
      .list({
        projectId: batch.projectId,
        recognitionStatus: 'confirmed',
        reimbursementStatus: 'unreimbursed',
        pageSize: '200',
      })
      .catch(() => ({ items: [] }));
    const memberIds = new Set(batch.invoices.map((item) => item.invoiceId));
    eligible = available.items.filter((item) => !memberIds.has(item.id));
  }

  const summary = batch.summary;
  const cards = [
    ['批次发票', `${summary.invoiceCount} 张`, ''],
    ['票面合计', moneyText(summary.faceTotalCents), 'accent'],
    [draft ? '计划报销' : '已登记报销', moneyText(batchTotal(batch)), ''],
    ['待到账', moneyText(summary.pendingArrivalCents), 'amber'],
    ['已到账', moneyText(summary.arrivedCents), 'green'],
  ];

  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">${esc(batch.name)}</h1>
        <p class="page-sub">
          ${badge(batch.status, batch.statusLabel)}
          · 项目 <a href="#/projects/${esc(batch.projectId)}">${esc(batch.projectName)}</a>
          ${
            draft
              ? '· 草稿：可改名、加入或移除发票'
              : `· 登记日期 ${esc(batch.reimbursementDate ?? '—')} · 发票清单已锁定`
          }
        </p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${draft ? '<button class="btn btn-primary" id="register-batch">登记报销</button>' : ''}
        ${
          !draft
            ? `<a class="btn btn-primary" href="${batches.exportUrl(batch.id)}" download>下载财务交付包</a>
               <a class="btn" href="${batches.xlsxUrl(batch.id)}" download>XLSX</a>
               <a class="btn" href="${batches.originalsUrl(batch.id)}" download>原件 ZIP</a>
               <a class="btn" href="${batches.csvUrl(batch.id)}" download>CSV</a>`
            : ''
        }
        <a class="btn" href="#/projects/${esc(batch.projectId)}">返回项目</a>
      </div>
    </div>

    <div class="cards">
      ${cards
        .map(
          ([label, value, tone]) => `
            <div class="metric ${tone}">
              <div class="metric-label">${esc(label)}</div>
              <div class="metric-value">${value}</div>
            </div>`,
        )
        .join('')}
    </div>

    ${
      draft
        ? `<div class="panel">
            <div class="panel-head"><h2>批次信息</h2></div>
            <div class="panel-body">
              <div class="field" style="max-width:520px">
                <label for="batch-name">批次名称</label>
                <div style="display:flex;gap:8px">
                  <input class="input" id="batch-name" maxlength="80" value="${esc(batch.name)}" />
                  <button class="btn" id="save-batch-name">保存名称</button>
                </div>
              </div>
            </div>
          </div>`
        : ''
    }

    <div class="panel">
      <div class="panel-head">
        <h2>批次发票</h2>
        <span class="spacer"></span>
        <span class="small muted">${draft ? '登记前可逐票调整金额' : '金额与状态来自单票最新记录'}</span>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>票号 / 票种</th>
              <th>开票日期</th>
              <th>销售方</th>
              <th class="num">票面合计</th>
              <th class="num">${draft ? '计划报销（元）' : '报销金额'}</th>
              <th>报销状态</th>
              <th class="num">实际到账</th>
              <th>到账日期</th>
              ${draft ? '<th class="actions">操作</th>' : ''}
            </tr>
          </thead>
          <tbody>
            ${batch.invoices
              .map((item) => {
                const invoice = item.invoice;
                return `<tr>
                  <td>
                    <div class="row-title">${invoiceLabel(invoice)}</div>
                    <div class="row-sub">${esc(invoice.invoiceTypeLabel)}</div>
                  </td>
                  <td>${esc(invoice.issueDate ?? '—')}</td>
                  <td>${esc(invoice.sellerName ?? '—')}</td>
                  <td class="num">${invoice.totalCents === null ? '—' : moneyText(invoice.totalCents)}</td>
                  <td class="num">
                    ${
                      draft
                        ? `<input class="input batch-amount" data-invoice-id="${esc(item.invoiceId)}"
                             type="number" step="0.01" min="0" value="${yuanFromCents(item.amountCents)}" />`
                        : moneyText(invoice.reimbursedAmountCents)
                    }
                  </td>
                  <td>${badge(invoice.reimbursementStatus, invoice.reimbursementStatusLabel)}</td>
                  <td class="num">${moneyText(invoice.arrivedAmountCents)}</td>
                  <td>${esc(invoice.arrivalDate ?? '—')}</td>
                  ${
                    draft
                      ? `<td class="actions"><button class="btn btn-sm btn-ghost remove-invoice" data-invoice-id="${esc(
                          item.invoiceId,
                        )}">移除</button></td>`
                      : ''
                  }
                </tr>`;
              })
              .join('') || `<tr><td colspan="${draft ? 9 : 8}"><div class="empty"><h3>批次中没有发票</h3><p>加入发票后再登记报销</p></div></td></tr>`}
          </tbody>
        </table>
      </div>
      ${
        draft
          ? `<div class="panel-foot">
              <span class="batch-total-line">计划合计 <strong id="batch-total">${moneyText(
                summary.plannedTotalCents,
              )}</strong></span>
              <span class="spacer"></span>
              <button class="btn" id="save-amounts">保存金额</button>
            </div>`
          : ''
      }
    </div>

    ${
      draft
        ? `<div class="panel">
            <div class="panel-head"><h2>加入发票</h2></div>
            <div class="panel-body">
              ${
                eligible.length
                  ? `<p class="small muted" style="margin-top:0">仅显示同项目、已确认且未报销的发票；已在其他批次的发票会被服务端拒绝。</p>
                     <div class="table-wrap">
                       <table class="table">
                         <thead><tr><th style="width:34px"></th><th>票号 / 票种</th><th>开票日期</th><th>销售方</th><th class="num">票面合计</th></tr></thead>
                         <tbody>
                           ${eligible
                             .map(
                               (invoice) => `<tr>
                                 <td><input type="checkbox" class="checkbox add-invoice-check" data-id="${esc(invoice.id)}" /></td>
                                 <td>${invoiceLabel(invoice)}<div class="row-sub">${esc(invoice.invoiceTypeLabel)}</div></td>
                                 <td>${esc(invoice.issueDate ?? '—')}</td>
                                 <td>${esc(invoice.sellerName ?? '—')}</td>
                                 <td class="num">${invoice.totalCents === null ? '—' : moneyText(invoice.totalCents)}</td>
                               </tr>`,
                             )
                             .join('')}
                         </tbody>
                       </table>
                     </div>
                     <div style="margin-top:12px"><button class="btn btn-primary" id="add-invoices">加入所选发票</button></div>`
                  : '<div class="empty"><h3>没有可加入的发票</h3><p>需要同项目下已确认、未报销，且未加入其他批次的发票</p></div>'
              }
            </div>
          </div>`
        : `<div class="banner banner-info"><div><strong>发票清单已锁定</strong>
             仍可在发票详情中登记到账或纠正金额/日期；本页汇总会随单票最新数据更新。</div></div>`
    }

    <div class="panel">
      <div class="panel-head"><h2>批次操作记录</h2></div>
      <div class="panel-body">
        <ul class="timeline">
          ${batch.events
            .slice()
            .reverse()
            .map(
              (event) => `<li>
                ${esc(ACTION_LABELS[event.action] ?? event.action)}
                <span class="muted">· ${esc(event.actorName ?? '系统')}</span>
                <span class="when">${esc(formatDateTime(event.createdAt))}</span>
              </li>`,
            )
            .join('')}
        </ul>
      </div>
    </div>
  `;

  const $ = (selector) => view.querySelector(selector);
  const rerender = () => renderBatchDetail(view, ctx, batchId);
  const updateTotal = () => {
    const totalEl = $('#batch-total');
    if (!totalEl) return;
    let total = 0;
    for (const input of view.querySelectorAll('.batch-amount')) {
      try {
        total += centsFromYuan(input.value, '报销金额') ?? 0;
      } catch {
        totalEl.textContent = '金额格式不正确';
        return;
      }
    }
    totalEl.textContent = moneyText(total);
  };
  view.querySelectorAll('.batch-amount').forEach((input) => input.addEventListener('input', updateTotal));

  const saveName = $('#save-batch-name');
  if (saveName) {
    saveName.addEventListener('click', async () => {
      try {
        await batches.update(batchId, { name: $('#batch-name').value });
        toast('批次名称已保存');
        await rerender();
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  }

  const saveAmounts = $('#save-amounts');
  if (saveAmounts) {
    saveAmounts.addEventListener('click', async () => {
      try {
        for (const item of batch.invoices) {
          const input = view.querySelector(`.batch-amount[data-invoice-id="${item.invoiceId}"]`);
          if (!input) continue;
          const amount = centsFromYuan(input.value, '报销金额');
          if (amount !== item.amountCents) {
            await batches.updateAmount(batchId, item.invoiceId, amount);
          }
        }
        toast('批次金额已保存');
        await rerender();
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  }

  view.querySelectorAll('.remove-invoice').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!confirm('从批次中移除这张发票？')) return;
      try {
        await batches.removeInvoice(batchId, button.dataset.invoiceId);
        toast('已移除发票');
        await rerender();
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  });

  const addButton = $('#add-invoices');
  if (addButton) {
    addButton.addEventListener('click', async () => {
      const invoiceIds = [...view.querySelectorAll('.add-invoice-check:checked')].map(
        (input) => input.dataset.id,
      );
      if (!invoiceIds.length) return toast('请先勾选要加入的发票', 'error');
      try {
        await batches.addInvoices(batchId, invoiceIds);
        toast(`已加入 ${invoiceIds.length} 张发票`);
        await rerender();
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  }

  const registerButton = $('#register-batch');
  if (registerButton) {
    registerButton.addEventListener('click', () => {
      if (!batch.invoices.length) return toast('批次中没有发票，不能登记', 'error');
      openRegisterDialog(batch, rerender);
    });
  }
}
