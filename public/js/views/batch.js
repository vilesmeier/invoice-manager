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
  arrival_registered: '登记到账',
  arrival_corrected: '更正到账',
  arrival_reversed: '撤销到账',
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

function openArrivalDialog(batch, onDone, arrival = null) {
  const isCorrection = Boolean(arrival);
  const oldAllocations = new Map(
    (arrival?.allocations ?? []).map((allocation) => [allocation.invoiceId, allocation.amountCents]),
  );
  const options = batch.invoices
    .map((item) => {
      const oldCents = oldAllocations.get(item.invoiceId) ?? 0;
      const capacityCents = Math.max(item.amountCents - (item.arrivedCents - oldCents), 0);
      return { item, oldCents, capacityCents };
    })
    .filter((option) => option.capacityCents > 0 || option.oldCents > 0);
  if (!options.length) {
    toast('批次已结清，没有可分配金额', 'error');
    return;
  }

  const dialog = document.createElement('dialog');
  dialog.innerHTML = `
    <form method="dialog">
      <div class="dialog-head"><h3>${isCorrection ? '更正到账记录' : '登记到账'}</h3></div>
      <div class="dialog-body">
        <div class="grid-2">
          <div class="field">
            <label for="arrival-date">到账日期</label>
            <input class="input" id="arrival-date" type="date" value="${esc(arrival?.receivedDate ?? todayIso())}" />
          </div>
          <div class="field">
            <label for="arrival-amount">本次实收金额（元）</label>
            <input class="input" id="arrival-amount" type="number" step="0.01" min="0.01"
              value="${arrival ? yuanFromCents(arrival.amountCents) : ''}" />
          </div>
          <div class="field">
            <label for="arrival-ref">流水号</label>
            <input class="input" id="arrival-ref" maxlength="120" value="${esc(arrival?.transactionRef ?? '')}" />
          </div>
          <div class="field">
            <label for="arrival-note">备注</label>
            <input class="input" id="arrival-note" maxlength="500" value="${esc(arrival?.note ?? '')}" />
          </div>
        </div>
        ${isCorrection ? `<div class="field">
          <label for="arrival-reason">更正原因</label>
          <input class="input" id="arrival-reason" maxlength="500" placeholder="必填，原记录会保留" />
        </div>` : ''}
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>发票</th><th class="num">报销金额</th><th class="num">已到账</th><th class="num">可分配</th><th class="num">本次分配（元）</th></tr></thead>
            <tbody>
              ${options
                .map(
                  ({ item, oldCents, capacityCents }) => `<tr>
                    <td>
                      <div class="row-title">${invoiceLabel(item.invoice)}</div>
                      <div class="row-sub">${esc(item.invoice.sellerName ?? '—')}${isCorrection && oldCents ? ` · 原分配 ${moneyText(oldCents)}` : ''}</div>
                    </td>
                    <td class="num">${moneyText(item.amountCents)}</td>
                    <td class="num">${moneyText(item.arrivedCents)}</td>
                    <td class="num">${moneyText(capacityCents)}</td>
                    <td class="num">
                      <input class="input arrival-allocation" data-invoice-id="${esc(item.invoiceId)}"
                        data-capacity="${capacityCents}" type="number" step="0.01" min="0"
                        value="${yuanFromCents(oldCents)}" />
                    </td>
                  </tr>`,
                )
                .join('')}
            </tbody>
          </table>
        </div>
        <div class="batch-total-line">
          <span class="muted">分配到票合计</span>
          <strong id="arrival-allocation-total">¥0.00</strong>
          <span class="spacer"></span>
          <button class="btn btn-sm" type="button" id="fill-arrival-amount">按未到账金额顺序分配</button>
        </div>
        <p class="small muted">分配合计必须等于本次实收金额；保存后单票进入「部分到账」或「已到账」。</p>
        <div id="arrival-error" class="form-error" hidden></div>
      </div>
      <div class="dialog-foot">
        <button class="btn" type="button" data-cancel>取消</button>
        <button class="btn btn-primary" type="submit">${isCorrection ? '保存更正' : '登记到账'}</button>
      </div>
    </form>`;

  document.body.appendChild(dialog);
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  const amountInput = dialog.querySelector('#arrival-amount');
  const totalEl = dialog.querySelector('#arrival-allocation-total');
  const errorEl = dialog.querySelector('#arrival-error');
  const allocationInputs = [...dialog.querySelectorAll('.arrival-allocation')];
  const idempotencyKey =
    globalThis.crypto?.randomUUID?.() ?? `arrival-${Date.now()}-${Math.random().toString(16).slice(2)}`;

  function allocationTotal() {
    let total = 0;
    for (const input of allocationInputs) {
      try {
        total += centsFromYuan(input.value, '分配金额') ?? 0;
      } catch {
        return null;
      }
    }
    return total;
  }
  function updateTotal() {
    const total = allocationTotal();
    totalEl.textContent = total === null ? '金额格式不正确' : moneyText(total);
  }
  allocationInputs.forEach((input) => input.addEventListener('input', updateTotal));
  amountInput.addEventListener('input', updateTotal);
  updateTotal();

  dialog.querySelector('#fill-arrival-amount').addEventListener('click', () => {
    const amount = centsFromYuan(amountInput.value, '本次实收金额') ?? 0;
    let remaining = amount;
    for (const input of allocationInputs) {
      const capacity = Number(input.dataset.capacity ?? 0);
      const allocated = Math.max(0, Math.min(capacity, remaining));
      input.value = yuanFromCents(allocated);
      remaining -= allocated;
    }
    updateTotal();
  });

  dialog.querySelector('[data-cancel]').addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  dialog.querySelector('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    errorEl.hidden = true;
    try {
      const amountCents = centsFromYuan(amountInput.value, '本次实收金额');
      if (!amountCents || amountCents <= 0) throw new Error('请填写大于 0 的本次实收金额');
      const allocations = [];
      for (const input of allocationInputs) {
        const allocationCents = centsFromYuan(input.value, '分配金额') ?? 0;
        if (allocationCents < 0) throw new Error('分配金额不能为负数');
        if (allocationCents > Number(input.dataset.capacity ?? 0)) {
          throw new Error('某张发票的分配金额超过其未到账金额');
        }
        if (allocationCents > 0) {
          allocations.push({ invoiceId: input.dataset.invoiceId, amountCents: allocationCents });
        }
      }
      const total = allocations.reduce((sum, item) => sum + item.amountCents, 0);
      if (total !== amountCents) throw new Error('分配到票合计必须等于本次实收金额');
      const payload = {
        receivedDate: dialog.querySelector('#arrival-date').value,
        amountCents,
        transactionRef: dialog.querySelector('#arrival-ref').value,
        note: dialog.querySelector('#arrival-note').value,
        idempotencyKey,
        allocations,
      };
      if (isCorrection) {
        payload.reason = dialog.querySelector('#arrival-reason').value;
        await batches.correctArrival(batch.id, arrival.id, payload);
      } else {
        await batches.registerArrival(batch.id, payload);
      }
      close();
      toast(isCorrection ? '到账记录已更正' : '到账已登记');
      await onDone();
    } catch (error) {
      errorEl.textContent = error.message;
      errorEl.hidden = false;
    }
  });
  dialog.showModal();
}

function openReverseArrivalDialog(batch, arrival, onDone) {
  const dialog = document.createElement('dialog');
  dialog.innerHTML = `
    <form method="dialog">
      <div class="dialog-head"><h3>撤销到账记录</h3></div>
      <div class="dialog-body">
        <p class="small muted">将撤销 ${esc(arrival.receivedDate)} 的 ${moneyText(arrival.amountCents)} 到账记录。原记录不会删除，会保留操作人、时间和原因。</p>
        <div class="field">
          <label for="reverse-reason">撤销原因</label>
          <textarea class="input" id="reverse-reason" rows="3" maxlength="500" required></textarea>
        </div>
        <div id="reverse-error" class="form-error" hidden></div>
      </div>
      <div class="dialog-foot">
        <button class="btn" type="button" data-cancel>取消</button>
        <button class="btn btn-danger" type="submit">确认撤销</button>
      </div>
    </form>`;
  document.body.appendChild(dialog);
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  const errorEl = dialog.querySelector('#reverse-error');
  dialog.querySelector('[data-cancel]').addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  dialog.querySelector('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    errorEl.hidden = true;
    try {
      const reason = dialog.querySelector('#reverse-reason').value.trim();
      if (!reason) throw new Error('请填写撤销原因');
      await batches.reverseArrival(batch.id, arrival.id, { reason });
      close();
      toast('到账记录已撤销');
      await onDone();
    } catch (error) {
      errorEl.textContent = error.message;
      errorEl.hidden = false;
    }
  });
  dialog.showModal();
}

function arrivalPanel(batch) {
  const arrivals = batch.arrivals ?? [];
  return `<div class="panel">
    <div class="panel-head">
      <h2>到账记录</h2>
      <span class="spacer"></span>
      ${
        batch.summary.pendingArrivalCents > 0
          ? '<button class="btn btn-primary" id="register-arrival">登记到账</button>'
          : '<span class="badge">已结清</span>'
      }
    </div>
    <div class="panel-body">
      ${
        arrivals.length
          ? `<div class="table-wrap"><table class="table">
              <thead><tr><th>到账日期</th><th class="num">金额</th><th>流水号 / 备注</th><th>逐票分配</th><th>操作人 / 时间</th><th>状态</th><th class="actions">操作</th></tr></thead>
              <tbody>
                ${arrivals
                  .map(
                    (arrival) => `<tr>
                      <td>${esc(arrival.receivedDate)}</td>
                      <td class="num">${moneyText(arrival.amountCents)}</td>
                      <td><div class="row-title">${esc(arrival.transactionRef)}</div><div class="row-sub">${esc(arrival.note ?? '—')}</div></td>
                      <td>${arrival.allocations
                        .map((allocation) => `<div class="row-sub">${esc(allocation.invoiceNumber ?? allocation.invoiceId)} · ${moneyText(allocation.amountCents)}</div>`)
                        .join('')}</td>
                      <td><div>${esc(arrival.createdBy ?? '—')}</div><div class="row-sub">${esc(formatDateTime(arrival.createdAt))}</div>${
                        arrival.reversedAt
                          ? `<div class="row-sub">撤销：${esc(arrival.reversedBy ?? '—')} · ${esc(formatDateTime(arrival.reversedAt))} · ${esc(arrival.reversalReason ?? '')}</div>`
                          : ''
                      }</td>
                      <td><span class="badge">${esc(arrival.statusLabel)}</span>${
                        arrival.replacesArrivalId ? '<div class="row-sub">更正记录</div>' : ''
                      }</td>
                      <td class="actions">${
                        arrival.status === 'active'
                          ? `<button class="btn btn-sm btn-ghost correct-arrival" data-arrival-id="${esc(arrival.id)}">更正</button>
                             <button class="btn btn-sm btn-ghost reverse-arrival" data-arrival-id="${esc(arrival.id)}">撤销</button>`
                          : '—'
                      }</td>
                    </tr>`,
                  )
                  .join('')}
              </tbody>
            </table></div>`
          : '<div class="empty"><h3>尚未登记到账</h3><p>登记第一笔到账后，这里会显示逐笔历史。</p></div>'
      }
    </div>
  </div>`;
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
    ['剩余待到账', moneyText(summary.pendingArrivalCents), 'amber'],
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

    ${!draft ? arrivalPanel(batch) : ''}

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
             到账请在本页「登记到账」中分配；登记或更正后，单票、批次、项目和导出使用同一到账口径。</div></div>`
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

  const registerArrivalButton = $('#register-arrival');
  if (registerArrivalButton) {
    registerArrivalButton.addEventListener('click', () => openArrivalDialog(batch, rerender));
  }
  view.querySelectorAll('.correct-arrival').forEach((button) => {
    button.addEventListener('click', () => {
      const arrival = batch.arrivals?.find((item) => item.id === button.dataset.arrivalId);
      if (arrival) openArrivalDialog(batch, rerender, arrival);
    });
  });
  view.querySelectorAll('.reverse-arrival').forEach((button) => {
    button.addEventListener('click', () => {
      const arrival = batch.arrivals?.find((item) => item.id === button.dataset.arrivalId);
      if (arrival) openReverseArrivalDialog(batch, arrival, rerender);
    });
  });
}
