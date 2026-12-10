import { batches, invoices } from '../api.js';
import {
  centsFromYuan,
  esc,
  formatDateTime,
  moneyText,
  toast,
  todayIso,
  yuanFromCents,
} from '../util.js';
import {
  confirmDialog,
  emptyState,
  icon,
  openFormDialog,
  pageHeader,
  setButtonBusy,
  statCard,
  statusBadge,
} from '../ui.js';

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
    ? `<span class="ticket-no">${esc(invoice.invoiceNumber)}</span>`
    : '<span class="ticket-no is-empty">未识别票号</span>';
}

function batchError(error) {
  const details = Array.isArray(error.details?.invoices)
    ? error.details.invoices
        .slice(0, 4)
        .map((item) => `${item.invoiceNumber ?? item.invoiceId}：${item.reason}`)
        .join('；')
    : '';
  return new Error(details ? `${error.message}：${details}` : error.message);
}

function registerDialog(batch, onDone) {
  const { dialog } = openFormDialog({
    title: '登记报销',
    description: '登记会再次校验每张发票，任意一张不符合条件时整批回滚。登记后清单锁定。',
    submitLabel: '确认登记',
    size: 'lg',
    body: `
      <div class="form-grid">
        <div class="field"><label for="batch-register-date">报销日期</label>
          <input class="input" id="batch-register-date" type="date" value="${esc(todayIso())}" /></div>
        <div class="field"><label>批次</label><div class="settings-status-line">${esc(
          batch.name,
        )} · ${batch.invoices.length} 张</div></div>
      </div>
      <div class="table-wrap" style="border:1px solid var(--line);border-radius:9px">
        <table class="table">
          <thead><tr><th>发票</th><th class="num">报销金额（元）</th></tr></thead>
          <tbody>
            ${batch.invoices
              .map(
                (item) => `<tr>
                  <td><div class="row-title">${invoiceLabel(item.invoice)}</div>
                    <div class="row-sub">${esc(item.invoice.sellerName ?? '销售方未识别')}</div></td>
                  <td class="num"><input class="input batch-register-amount" data-invoice-id="${esc(
                    item.invoiceId,
                  )}" inputmode="decimal" value="${yuanFromCents(item.amountCents)}" /></td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>
      <div class="batch-total-line"><span>登记合计</span><strong id="batch-register-total">${moneyText(
        batch.summary.plannedTotalCents,
      )}</strong></div>
      <p class="small muted" style="margin:0">登记后如需回退，只能恢复登记前的备份；请先确认每张票的金额与归属。</p>
    `,
    onSubmit: async ({ dialog: current }) => {
      const inputs = [...current.querySelectorAll('.batch-register-amount')];
      const items = inputs.map((input) => ({
        invoiceId: input.dataset.invoiceId,
        amountCents: centsFromYuan(input.value, '报销金额'),
      }));
      if (items.some((item) => item.amountCents === null)) {
        throw new Error('请填写每张发票的报销金额');
      }
      try {
        await batches.register(batch.id, {
          reimbursementDate: current.querySelector('#batch-register-date').value,
          items,
        });
      } catch (error) {
        throw batchError(error);
      }
      toast('批次已登记报销');
      await onDone();
    },
  });

  const inputs = [...dialog.querySelectorAll('.batch-register-amount')];
  const totalEl = dialog.querySelector('#batch-register-total');
  const update = () => {
    let total = 0;
    for (const input of inputs) {
      try {
        total += centsFromYuan(input.value, '报销金额') ?? 0;
      } catch {
        totalEl.textContent = '金额格式不正确';
        return;
      }
    }
    totalEl.textContent = moneyText(total);
  };
  inputs.forEach((input) => input.addEventListener('input', update));
  update();
}

function arrivalDialog(batch, onDone, arrival = null) {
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
  const idempotencyKey =
    globalThis.crypto?.randomUUID?.() ?? `arrival-${Date.now()}-${Math.random().toString(16).slice(2)}`;

  const { dialog } = openFormDialog({
    title: isCorrection ? '更正到账记录' : '登记到账',
    description: '一次到账可以分配到多张发票；分配合计必须等于本次实收金额。',
    submitLabel: isCorrection ? '保存更正' : '登记到账',
    size: 'lg',
    body: `
      <div class="form-grid">
        <div class="field"><label for="arrival-date">到账日期</label>
          <input class="input" id="arrival-date" type="date" value="${esc(
            arrival?.receivedDate ?? todayIso(),
          )}" /></div>
        <div class="field"><label for="arrival-amount">本次实收金额（元）</label>
          <input class="input" id="arrival-amount" inputmode="decimal" placeholder="0.00"
            value="${arrival ? yuanFromCents(arrival.amountCents) : ''}" /></div>
        <div class="field"><label for="arrival-ref">流水号</label>
          <input class="input" id="arrival-ref" maxlength="120" placeholder="用于与银行流水对应" required value="${esc(
            arrival?.transactionRef ?? '',
          )}" /></div>
        <div class="field"><label for="arrival-note">备注（可选）</label>
          <input class="input" id="arrival-note" maxlength="500" value="${esc(
            arrival?.note ?? '',
          )}" /></div>
      </div>
      ${
        isCorrection
          ? `<div class="field"><label for="arrival-reason">更正原因</label>
              <input class="input" id="arrival-reason" maxlength="500" placeholder="必填，原记录会保留" /></div>`
          : ''
      }
      <div class="table-wrap" style="border:1px solid var(--line);border-radius:9px">
        <table class="table">
          <thead><tr><th>发票</th><th class="num">报销金额</th><th class="num">已到账</th><th class="num">可分配</th><th class="num">本次分配（元）</th></tr></thead>
          <tbody>
            ${options
              .map(
                ({ item, oldCents, capacityCents }) => `<tr>
                  <td><div class="row-title">${invoiceLabel(item.invoice)}</div>
                    <div class="row-sub">${esc(item.invoice.sellerName ?? '销售方未识别')}${
                      isCorrection && oldCents ? ` · 原分配 ${moneyText(oldCents)}` : ''
                    }</div></td>
                  <td class="num">${moneyText(item.amountCents)}</td>
                  <td class="num">${moneyText(item.arrivedCents)}</td>
                  <td class="num">${moneyText(capacityCents)}</td>
                  <td class="num"><input class="input arrival-allocation" data-invoice-id="${esc(
                    item.invoiceId,
                  )}" data-capacity="${capacityCents}" inputmode="decimal"
                    value="${yuanFromCents(oldCents)}" /></td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>
      <div class="batch-total-line">
        <span>分配到票合计</span><strong id="arrival-allocation-total">¥0.00</strong>
        <span class="spacer"></span>
        <button class="btn btn-sm" type="button" id="fill-arrival-amount">按未到账金额顺序分配</button>
      </div>
      <p class="small muted" style="margin:0">保存后逐票累计到账；未结清显示「部分到账」，结清显示「已到账」。</p>
    `,
    onSubmit: async ({ dialog: current }) => {
      const amountInput = current.querySelector('#arrival-amount');
      const amountCents = centsFromYuan(amountInput.value, '本次实收金额');
      if (!amountCents || amountCents <= 0) throw new Error('请填写大于 0 的本次实收金额');
      const allocationInputs = [...current.querySelectorAll('.arrival-allocation')];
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
      const transactionRef = current.querySelector('#arrival-ref').value.trim();
      if (!transactionRef) throw new Error('请填写银行流水号，便于后续对账');
      const payload = {
        receivedDate: current.querySelector('#arrival-date').value,
        amountCents,
        transactionRef,
        note: current.querySelector('#arrival-note').value,
        idempotencyKey,
        allocations,
      };
      try {
        if (isCorrection) {
          payload.reason = current.querySelector('#arrival-reason').value;
          await batches.correctArrival(batch.id, arrival.id, payload);
        } else {
          await batches.registerArrival(batch.id, payload);
        }
      } catch (error) {
        throw batchError(error);
      }
      toast(isCorrection ? '到账记录已更正' : '到账已登记');
      await onDone();
    },
  });

  const amountInput = dialog.querySelector('#arrival-amount');
  const totalEl = dialog.querySelector('#arrival-allocation-total');
  const allocationInputs = [...dialog.querySelectorAll('.arrival-allocation')];
  const allocationTotal = () => {
    let total = 0;
    for (const input of allocationInputs) {
      try {
        total += centsFromYuan(input.value, '分配金额') ?? 0;
      } catch {
        return null;
      }
    }
    return total;
  };
  const updateTotal = () => {
    const total = allocationTotal();
    totalEl.textContent = total === null ? '金额格式不正确' : moneyText(total);
  };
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
}

function reverseArrivalDialog(batch, arrival, onDone) {
  openFormDialog({
    title: '撤销到账记录',
    description: '原记录不会删除，会保留操作人、时间、金额和撤销原因。',
    submitLabel: '确认撤销',
    danger: true,
    body: `<p class="dialog-copy">将撤销 ${esc(arrival.receivedDate)} 的 ${moneyText(
      arrival.amountCents,
    )} 到账记录，并回滚逐票到账金额。</p>
      <div class="field"><label for="reverse-reason">撤销原因</label>
        <textarea class="textarea" id="reverse-reason" maxlength="500" required placeholder="必填"></textarea></div>`,
    onSubmit: async ({ dialog }) => {
      const reason = dialog.querySelector('#reverse-reason').value.trim();
      if (!reason) throw new Error('请填写撤销原因');
      await batches.reverseArrival(batch.id, arrival.id, { reason });
      toast('到账记录已撤销');
      await onDone();
    },
  });
}

function arrivalList(batch) {
  const arrivals = batch.arrivals ?? [];
  if (!arrivals.length) {
    return emptyState({
      iconName: 'wallet',
      title: '尚未登记到账',
      body: batch.summary.pendingArrivalCents > 0
        ? '登记第一笔到账后，这里会显示逐笔历史与逐票分配。'
        : '批次已结清，没有待到账金额。',
      compact: true,
    });
  }
  return `<div class="arrival-list">
    ${arrivals
      .slice()
      .reverse()
      .map((arrival) => {
        const active = arrival.status === 'active';
        return `<article class="arrival-item ${active ? '' : 'arrival-reversed'}">
          <div class="arrival-top">
            <span class="date">${esc(arrival.receivedDate)}</span>
            ${statusBadge(arrival.status, arrival.statusLabel, {
              tone: active ? 'success' : 'neutral',
            })}
            ${arrival.replacesArrivalId ? '<span class="source-chip">更正记录</span>' : ''}
            <span class="arrival-amount">${moneyText(arrival.amountCents)}</span>
          </div>
          <div class="arrival-meta">
            <span>${arrival.transactionRef ? `流水 ${esc(arrival.transactionRef)}` : '未填写流水号'}</span>
            ${arrival.note ? `<span>· ${esc(arrival.note)}</span>` : ''}
            <span>· ${esc(arrival.createdBy ?? '系统')} ${esc(formatDateTime(arrival.createdAt))}</span>
            ${
              arrival.reversedAt
                ? `<span>· 撤销 ${esc(arrival.reversedBy ?? '')} ${esc(
                    formatDateTime(arrival.reversedAt),
                  )} ${esc(arrival.reversalReason ?? '')}</span>`
                : ''
            }
            ${
              active
                ? `<span class="arrival-actions">
                    <button class="btn btn-sm btn-ghost correct-arrival" type="button" data-arrival-id="${esc(
                      arrival.id,
                    )}">${icon('edit', 12)}更正</button>
                    <button class="btn btn-sm btn-ghost reverse-arrival" type="button" data-arrival-id="${esc(
                      arrival.id,
                    )}">撤销</button>
                  </span>`
                : ''
            }
          </div>
          ${
            arrival.allocations.length
              ? `<div class="arrival-allocations">${arrival.allocations
                  .map(
                    (allocation) =>
                      `<span class="arrival-allocation">${esc(
                        allocation.invoiceNumber ?? allocation.invoiceId.slice(0, 8),
                      )} · ${moneyText(allocation.amountCents)}</span>`,
                  )
                  .join('')}</div>`
              : ''
          }
        </article>`;
      })
      .join('')}
  </div>`;
}

export async function renderBatchDetail(view, ctx, batchId) {
  let batch;
  try {
    batch = await batches.detail(batchId);
  } catch (error) {
    view.innerHTML = `<div class="standalone-state">
      <div class="empty-icon danger">${icon('alert-circle', 24)}</div>
      <h1>无法打开报销批次</h1>
      <p>${esc(error.message)}</p>
      <div class="state-actions"><a class="btn" href="#/batches">${icon('arrow-left', 15)}返回批次列表</a></div>
    </div>`;
    return;
  }

  const draft = batch.status === 'draft';
  const summary = batch.summary;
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

  const progress = draft
    ? ['当前草稿', '登记报销', '登记到账']
    : ['草稿已登记', '报销已登记', summary.pendingArrivalCents > 0 ? '待到账' : '批次已结清'];
  const stepState = (index) => {
    if (index === 0) return 'is-done';
    if (draft) return index === 1 ? 'is-current' : '';
    if (index === 1) return 'is-done';
    return summary.pendingArrivalCents > 0 ? 'is-current' : 'is-done';
  };

  const actions = draft
    ? `<button class="btn btn-primary" type="button" id="register-batch" ${
        batch.invoices.length ? '' : 'disabled'
      }>${icon('check', 15)}登记报销</button>`
    : `<a class="btn btn-primary" href="${batches.exportUrl(batch.id)}" download>${icon(
        'download',
        15,
      )}财务交付包</a>
       <a class="btn" href="${batches.csvUrl(batch.id)}" download>${icon('download', 14)}CSV</a>`;

  const backFromBatch = `batch:${batch.id}`;
  const invoiceHref = (id) => `#/invoices/${esc(id)}?from=${encodeURIComponent(backFromBatch)}`;

  view.innerHTML = `<div class="page batch-detail-page">
    ${pageHeader({
      eyebrow: `报销批次 · ${batch.statusLabel}`,
      title: `${esc(batch.name)} ${statusBadge(batch.status, batch.statusLabel)}`,
      description: `项目 <a href="#/projects/${esc(batch.projectId)}">${esc(
        batch.projectName,
      )}</a> · ${
        draft
          ? '草稿：可修改名称、金额、加入或移除发票；登记后锁定清单。'
          : `已登记 ${esc(batch.reimbursementDate ?? '')} · 可登记分次到账并导出财务交付包。`
      }`,
      back: { href: '#/batches', label: '返回批次列表' },
      actions,
    })}

    <div class="batch-progress" aria-label="批次流程">
      ${progress
        .map(
          (label, index) => `<div class="progress-step ${stepState(index)}">
            <span class="n">${index + 1}</span><span>${label}</span>
          </div>${index < progress.length - 1 ? '<span class="progress-line"></span>' : ''}`,
        )
        .join('')}
      <span class="spacer"></span>
      <span class="small muted">金额口径：票面 → 计划 / 登记 → 到账</span>
    </div>

    <div class="batch-meta-strip">
      <div class="item"><div class="k">所属项目</div><div class="v"><a href="#/projects/${esc(
        batch.projectId,
      )}">${esc(batch.projectName)}</a></div></div>
      <div class="item"><div class="k">发票张数</div><div class="v">${summary.invoiceCount} 张</div></div>
      <div class="item"><div class="k">${draft ? '创建时间' : '报销日期'}</div><div class="v">${
        draft ? esc(formatDateTime(batch.createdAt)) : esc(batch.reimbursementDate ?? '—')
      }</div></div>
      <div class="item"><div class="k">${draft ? '最后修改' : '登记时间'}</div><div class="v">${
        draft ? esc(formatDateTime(batch.updatedAt)) : esc(formatDateTime(batch.registeredAt))
      }</div></div>
    </div>

    <div class="stat-grid">
      ${statCard({ label: '票面合计', value: moneyText(summary.faceTotalCents), foot: `${summary.invoiceCount} 张发票` })}
      ${statCard({
        label: draft ? '计划报销' : '登记报销',
        value: moneyText(batchTotal(batch)),
        foot: draft ? '登记时写入单票' : '财务锁定口径',
      })}
      ${statCard({
        label: '待到账',
        value: moneyText(summary.pendingArrivalCents),
        foot: '登记报销 − 实际到账',
        tone: 'warn',
      })}
      ${statCard({
        label: '实际到账',
        value: moneyText(summary.arrivedCents),
        foot: summary.pendingArrivalCents > 0 ? '仍有未结清金额' : '已结清',
        tone: 'success',
      })}
    </div>

    <div class="section-heading"><div><div class="section-title">批次明细</div>
      <div class="section-desc">${draft ? '草稿金额默认为票面价税合计，可按实际报销规则调整。' : '清单已锁定；到账在下方按笔登记并分配到票。'}</div>
    </div></div>

    <div class="batch-detail-grid">
      <div class="batch-detail-main">
        <section class="panel" aria-labelledby="batch-invoices-title">
          <div class="panel-head">
            <h2 id="batch-invoices-title">批次发票</h2>
            <span class="status status-neutral"><span class="status-dot"></span>${summary.invoiceCount} 张</span>
            <span class="spacer"></span>
            <span class="small muted">${draft ? '登记后金额与状态锁定' : '逐票状态来自最新记录'}</span>
          </div>
          <div class="table-wrap desktop-table">
            <table class="table">
              <thead><tr><th>票号 / 票种</th><th>开票日期</th><th>销售方</th><th class="num">票面合计</th>
                <th class="num">${draft ? '计划报销（元）' : '报销金额'}</th><th>状态</th><th class="num">实际到账</th>
                ${draft ? '<th class="actions">操作</th>' : ''}</tr></thead>
              <tbody>
                ${
                  batch.invoices.length
                    ? batch.invoices
                        .map((item) => {
                          const invoice = item.invoice;
                          return `<tr>
                            <td><a class="invoice-link" href="${invoiceHref(invoice.id)}">${invoiceLabel(
                              invoice,
                            )}</a><div class="row-sub">${esc(invoice.invoiceTypeLabel)}</div></td>
                            <td class="nowrap">${esc(invoice.issueDate ?? '—')}</td>
                            <td>${esc(invoice.sellerName ?? '—')}</td>
                            <td class="num">${moneyText(invoice.totalCents)}</td>
                            <td class="num">${
                              draft
                                ? `<input class="input batch-amount" data-layout="desktop" data-invoice-id="${esc(
                                    item.invoiceId,
                                  )}" inputmode="decimal" value="${yuanFromCents(item.amountCents)}" aria-label="计划报销金额" />`
                                : moneyText(invoice.reimbursedAmountCents ?? item.amountCents)
                            }</td>
                            <td>${statusBadge(invoice.reimbursementStatus, invoice.reimbursementStatusLabel)}</td>
                            <td class="num">${moneyText(item.arrivedCents)}</td>
                            ${
                              draft
                                ? `<td class="actions"><button class="btn btn-sm btn-ghost remove-invoice" type="button" data-invoice-id="${esc(
                                    item.invoiceId,
                                  )}">移除</button></td>`
                                : ''
                            }
                          </tr>`;
                        })
                        .join('')
                    : `<tr><td colspan="${draft ? 8 : 7}">${emptyState({
                        iconName: 'receipt',
                        title: '批次里还没有发票',
                        body: draft ? '在下方加入同项目、已确认、未报销的发票。' : '批次创建时没有加入发票。',
                        compact: true,
                      })}</td></tr>`
                }
              </tbody>
            </table>
          </div>
          <div class="mobile-invoice-list">
            ${
              batch.invoices.length
                ? batch.invoices
                    .map((item) => {
                      const invoice = item.invoice;
                      return `<article class="invoice-card">
                        <div class="invoice-card-top">
                          <div class="invoice-card-main">
                            <a class="invoice-link" href="${invoiceHref(invoice.id)}">${invoiceLabel(invoice)}</a>
                            <div class="invoice-card-meta"><span>${esc(invoice.issueDate ?? '—')}</span><span class="dot"></span>
                              <span class="seller">${esc(invoice.sellerName ?? '—')}</span></div>
                            <div class="invoice-card-tags">${statusBadge(
                              invoice.reimbursementStatus,
                              invoice.reimbursementStatusLabel,
                            )}</div>
                          </div>
                          <div class="invoice-card-amount">${moneyText(
                            draft ? item.amountCents : invoice.reimbursedAmountCents ?? item.amountCents,
                          )}</div>
                        </div>
                        ${
                          draft
                            ? `<div class="invoice-card-foot">
                                <label class="small muted" for="m-amount-${esc(item.invoiceId)}">计划报销</label>
                                <input class="input batch-amount" id="m-amount-${esc(
                                  item.invoiceId,
                                )}" data-layout="mobile" data-invoice-id="${esc(
                                  item.invoiceId,
                                )}" inputmode="decimal" value="${yuanFromCents(item.amountCents)}" />
                                <button class="btn btn-sm btn-ghost remove-invoice" type="button" data-invoice-id="${esc(
                                  item.invoiceId,
                                )}">移除</button>
                              </div>`
                            : `<div class="invoice-card-foot"><span>票面 ${moneyText(
                                invoice.totalCents,
                              )}</span><span>·</span><span>到账 ${moneyText(item.arrivedCents)}</span></div>`
                        }
                      </article>`;
                    })
                    .join('')
                : emptyState({
                    iconName: 'receipt',
                    title: '批次里还没有发票',
                    body: draft ? '在下方加入同项目、已确认、未报销的发票。' : '批次创建时没有加入发票。',
                    compact: true,
                  })
            }
          </div>
          ${
            draft
              ? `<div class="panel-foot">
                  <span class="batch-total-line">计划合计 <strong id="batch-total">${moneyText(
                    summary.plannedTotalCents,
                  )}</strong></span>
                  <span class="spacer"></span>
                  <button class="btn" type="button" id="save-amounts">${icon('check', 14)}保存金额</button>
                </div>`
              : ''
          }
        </section>

        <section class="panel" aria-labelledby="arrivals-title">
          <div class="panel-head">
            <h2 id="arrivals-title">到账记录</h2>
            <span class="spacer"></span>
            ${
              !draft && summary.pendingArrivalCents > 0
                ? `<button class="btn btn-primary btn-sm" type="button" id="register-arrival">${icon(
                    'wallet',
                    14,
                  )}登记到账</button>`
                : !draft
                  ? '<span class="status status-success"><span class="status-dot"></span>已结清</span>'
                  : '<span class="small muted">登记报销后可登记到账</span>'
            }
          </div>
          <div class="panel-body" style="padding:0">
            ${
              draft
                ? emptyState({
                    iconName: 'wallet',
                    title: '登记后开始记录到账',
                    body: '草稿阶段不写回报销状态；登记报销后才能登记第一笔到账。',
                    compact: true,
                  })
                : arrivalList(batch)
            }
          </div>
        </section>

        ${
          draft
            ? `<section class="panel" aria-labelledby="add-invoices-title">
                <div class="panel-head">
                  <h2 id="add-invoices-title">加入发票</h2>
                  <span class="spacer"></span>
                  <span class="small muted">仅同项目、已确认、未报销且未在其他批次</span>
                </div>
                <div class="panel-body">
                  ${
                    eligible.length
                      ? `<div class="add-invoice-tools">
                          <div class="search-box">${icon('search', 15, 'search-icon')}
                            <label class="sr-only" for="eligible-search">搜索可加入发票</label>
                            <input class="input" id="eligible-search" type="search" placeholder="搜索票号或销售方" autocomplete="off" />
                          </div>
                          <span class="small muted">${eligible.length} 张可用</span>
                        </div>
                        <div class="add-invoice-list" id="eligible-list">
                          ${eligible
                            .map(
                              (invoice) => `<label class="add-invoice-row" data-search="${esc(
                                `${invoice.invoiceNumber ?? ''} ${invoice.sellerName ?? ''}`.toLowerCase(),
                              )}">
                                <input type="checkbox" class="checkbox add-invoice-check" data-id="${esc(
                                  invoice.id,
                                )}" />
                                <span class="no">${esc(invoice.invoiceNumber ?? '未识别票号')}</span>
                                <span class="seller">${esc(invoice.sellerName ?? '—')}</span>
                                <span class="amount">${moneyText(invoice.totalCents)}</span>
                              </label>`,
                            )
                            .join('')}
                        </div>
                        <div class="settings-actions" style="margin-top:10px">
                          <button class="btn btn-primary" type="button" id="add-invoices">${icon(
                            'plus',
                            14,
                          )}加入所选发票</button>
                        </div>`
                      : emptyState({
                          iconName: 'folder',
                          title: '没有可加入的发票',
                          body: '需要同项目下已确认、未报销，且尚未加入其他批次的发票。',
                          compact: true,
                        })
                  }
                </div>
              </section>`
            : ''
        }

        <section class="panel" aria-labelledby="batch-events-title">
          <div class="panel-head"><h2 id="batch-events-title">批次操作记录</h2><span class="spacer"></span>
            <span class="small muted">${batch.events.length} 条</span></div>
          <div class="panel-body">
            ${
              batch.events.length
                ? `<ul class="timeline">${batch.events
                    .slice()
                    .reverse()
                    .map(
                      (event) => `<li>${esc(ACTION_LABELS[event.action] ?? event.action)}
                        <span class="actor">· ${esc(event.actorName ?? '系统')}</span>
                        <span class="when">${esc(formatDateTime(event.createdAt))}</span></li>`,
                    )
                    .join('')}</ul>`
                : '<p class="small muted">还没有操作记录。</p>'
            }
          </div>
        </section>
      </div>

      <aside class="batch-detail-side">
        ${
          draft
            ? `<section class="panel">
                <div class="panel-head"><h2>草稿信息</h2></div>
                <div class="panel-body">
                  <div class="field"><label for="batch-name">批次名称</label>
                    <div class="draft-name-row">
                      <input class="input" id="batch-name" maxlength="80" value="${esc(batch.name)}" />
                      <button class="btn" type="button" id="save-batch-name">保存</button>
                    </div>
                  </div>
                  <p class="small muted" style="margin:10px 0 0">草稿不会影响单票报销状态；登记后清单锁定。</p>
                </div>
              </section>`
            : `<section class="panel">
                <div class="panel-head"><h2>财务交付</h2></div>
                <div class="panel-body">
                  <div class="export-grid">
                    <a class="export-link" href="${batches.exportUrl(batch.id)}" download>
                      ${icon('download', 16)}<span><strong>交付包</strong><small>XLSX + 原件 ZIP</small></span>
                    </a>
                    <a class="export-link" href="${batches.xlsxUrl(batch.id)}" download>
                      ${icon('file', 16)}<span><strong>XLSX</strong><small>汇总与逐票明细</small></span>
                    </a>
                    <a class="export-link" href="${batches.originalsUrl(batch.id)}" download>
                      ${icon('paperclip', 16)}<span><strong>原件 ZIP</strong><small>按明细序号命名</small></span>
                    </a>
                    <a class="export-link" href="${batches.csvUrl(batch.id)}" download>
                      ${icon('download', 16)}<span><strong>CSV</strong><small>继续加工</small></span>
                    </a>
                  </div>
                  <p class="settings-danger-note" style="margin-top:10px">导出使用批次登记快照与当前到账数据；缺失原件会在 XLSX 中标记。</p>
                </div>
              </section>`
        }

        <section class="panel">
          <div class="panel-head"><h2>流程提示</h2></div>
          <div class="panel-body">
            <ul class="capability-list">
              <li>${icon('check-circle', 14)}草稿只调整计划金额，不影响单票状态。</li>
              <li>${icon('lock', 14)}登记后清单锁定，逐票报销金额写入发票。</li>
              <li>${icon('wallet', 14)}到账可以分多笔登记，分配合计必须等于实收。</li>
              <li>${icon('refresh', 14)}撤销或更正到账会保留原记录与原因。</li>
            </ul>
          </div>
        </section>

        <section class="panel">
          <div class="panel-head"><h2>批次凭证</h2></div>
          <div class="panel-body">
            <div class="settings-status-line">${icon('calendar', 13)}${
              draft ? '尚未登记报销' : `报销日期 ${esc(batch.reimbursementDate ?? '—')}`
            }</div>
            <div class="settings-status-line" style="margin-top:6px">${icon('user', 13)}${
              draft ? '草稿由当前成员维护' : '登记人与时间已写入操作记录'
            }</div>
            <div class="settings-status-line" style="margin-top:6px">${icon('clock', 13)}创建 ${esc(
              formatDateTime(batch.createdAt),
            )}</div>
          </div>
        </section>
      </aside>
    </div>
  </div>`;

  const $ = (selector) => view.querySelector(selector);
  const rerender = async () => {
    const scrollY = window.scrollY;
    await renderBatchDetail(view, ctx, batchId);
    window.scrollTo({ top: scrollY, behavior: 'instant' });
  };

  function amountInputs() {
    const map = new Map();
    for (const input of view.querySelectorAll('.batch-amount')) {
      if (!map.has(input.dataset.invoiceId)) map.set(input.dataset.invoiceId, input);
    }
    return map;
  }

  function updatePlanTotal() {
    const totalEl = $('#batch-total');
    if (!totalEl) return;
    let total = 0;
    for (const input of amountInputs().values()) {
      try {
        total += centsFromYuan(input.value, '报销金额') ?? 0;
      } catch {
        totalEl.textContent = '金额格式不正确';
        return;
      }
    }
    totalEl.textContent = moneyText(total);
  }

  const inputs = [...view.querySelectorAll('.batch-amount')];
  inputs.forEach((input) => {
    input.addEventListener('input', () => {
      for (const peer of inputs) {
        if (peer !== input && peer.dataset.invoiceId === input.dataset.invoiceId) peer.value = input.value;
      }
      updatePlanTotal();
    });
  });
  updatePlanTotal();

  $('#save-batch-name')?.addEventListener('click', async () => {
    const button = $('#save-batch-name');
    const restore = setButtonBusy(button, true, '保存中…');
    try {
      await batches.update(batchId, { name: $('#batch-name').value });
      toast('批次名称已保存');
      await rerender();
    } catch (error) {
      toast(error.message, 'error');
      restore();
    }
  });

  $('#save-amounts')?.addEventListener('click', async () => {
    const button = $('#save-amounts');
    const restore = setButtonBusy(button, true, '保存中…');
    try {
      for (const item of batch.invoices) {
        const input = amountInputs().get(item.invoiceId);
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
      restore();
    }
  });

  view.querySelectorAll('.remove-invoice').forEach((button) => {
    button.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: '从批次中移除这张发票？',
        body: '移除后这张票会恢复为可加入批次的候选，计划金额不再计入本批次。',
        confirmLabel: '移除发票',
      });
      if (!ok) return;
      try {
        await batches.removeInvoice(batchId, button.dataset.invoiceId);
        toast('已移除发票');
        await rerender();
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  });

  $('#eligible-search')?.addEventListener('input', (event) => {
    const q = event.target.value.trim().toLowerCase();
    view.querySelectorAll('#eligible-list .add-invoice-row').forEach((row) => {
      row.hidden = Boolean(q) && !row.dataset.search.includes(q);
    });
  });

  $('#add-invoices')?.addEventListener('click', async () => {
    const ids = [...view.querySelectorAll('.add-invoice-check:checked')].map((input) => input.dataset.id);
    if (!ids.length) return toast('请先勾选要加入的发票', 'error');
    const button = $('#add-invoices');
    const restore = setButtonBusy(button, true, '加入中…');
    try {
      await batches.addInvoices(batchId, ids);
      toast(`已加入 ${ids.length} 张发票`);
      await rerender();
    } catch (error) {
      toast(batchError(error).message, 'error');
      restore();
    }
  });

  $('#register-batch')?.addEventListener('click', () => {
    if (!batch.invoices.length) return toast('批次中没有发票，不能登记', 'error');
    registerDialog(batch, rerender);
  });

  $('#register-arrival')?.addEventListener('click', () => arrivalDialog(batch, rerender));

  view.querySelectorAll('.correct-arrival').forEach((button) => {
    button.addEventListener('click', () => {
      const arrival = batch.arrivals?.find((item) => item.id === button.dataset.arrivalId);
      if (arrival) arrivalDialog(batch, rerender, arrival);
    });
  });
  view.querySelectorAll('.reverse-arrival').forEach((button) => {
    button.addEventListener('click', () => {
      const arrival = batch.arrivals?.find((item) => item.id === button.dataset.arrivalId);
      if (arrival) reverseArrivalDialog(batch, arrival, rerender);
    });
  });

  void ctx;
}
