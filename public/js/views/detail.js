import { invoices, projects } from '../api.js';
import {
  badge,
  centsFromYuan,
  esc,
  fmtMoney,
  formatDateTime,
  moneyText,
  sourceBadge,
  toast,
  todayIso,
  yuanFromCents,
} from '../util.js';

const ACTION_LABELS = {
  uploaded: '上传原件',
  recognized: '自动识别完成',
  recognition_failed: '识别失败',
  recognition_retried: '重新识别',
  confirmed: '确认入账',
  reconfirmed: '更新已确认字段',
  fields_updated: '修改票面字段',
  project_assigned: '归入项目',
  project_cleared: '移出项目',
  reimbursement_updated: '更新报销/到账',
  batch_reimbursement_registered: '报销批次登记',
};

function fieldRow(options) {
  const { label, name, value, source, conflicts, type = 'text', placeholder = '', mono = false } = options;
  const conflictList = conflicts?.[name];
  const badgeHtml = source ? sourceBadge(source) : '';
  return `
    <div class="field-row">
      <label for="f-${name}">${esc(label)}</label>
      <div class="value">
        <input
          class="input ${mono ? 'mono' : ''}"
          id="f-${name}"
          data-field="${name}"
          type="${type}"
          value="${esc(value ?? '')}"
          placeholder="${esc(placeholder)}"
          ${type === 'number' ? 'step="0.01"' : ''}
        />
        ${badgeHtml ? `<div class="meta">${badgeHtml}</div>` : ''}
        ${
          conflictList?.length
            ? `<div class="conflict-hint">识别值存在差异：${conflictList.map((item) => esc(item)).join(' / ')}</div>`
            : ''
        }
      </div>
    </div>`;
}

function openFormDialog({ title, fields, submitLabel = '保存', onSubmit }) {
  const dialog = document.createElement('dialog');
  dialog.innerHTML = `
    <form method="dialog" class="dialog-form">
      <div class="dialog-head"><h3>${esc(title)}</h3></div>
      <div class="dialog-body">
        ${fields
          .map(
            (field) => `
          <div class="field">
            <label for="dlg-${field.name}">${esc(field.label)}</label>
            ${
              field.options
                ? `<select class="select" id="dlg-${field.name}" name="${field.name}">
                    ${field.options
                      .map(
                        (option) =>
                          `<option value="${esc(option.value)}" ${
                            option.value === field.value ? 'selected' : ''
                          }>${esc(option.label)}</option>`,
                      )
                      .join('')}
                  </select>`
                : `<input class="input" id="dlg-${field.name}" name="${field.name}" type="${field.type ?? 'text'}"
                     value="${esc(field.value ?? '')}" ${field.step ? `step="${field.step}"` : ''}
                     ${field.readonly ? 'readonly' : ''} />`
            }
            ${field.hint ? `<span class="small muted">${esc(field.hint)}</span>` : ''}
          </div>`,
          )
          .join('')}
        <div id="dlg-error" class="form-error" hidden></div>
      </div>
      <div class="dialog-foot">
        <button class="btn" type="button" data-cancel>取消</button>
        <button class="btn btn-primary" type="submit">${esc(submitLabel)}</button>
      </div>
    </form>
  `;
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
    const values = {};
    for (const field of fields) {
      values[field.name] = dialog.querySelector(`[name="${field.name}"]`).value;
    }
    const errorBox = dialog.querySelector('#dlg-error');
    errorBox.hidden = true;
    try {
      await onSubmit(values);
      close();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    }
  });
  dialog.showModal();
}

export async function renderDetail(view, ctx, invoiceId) {
  const isAdmin = ctx.me.user.role === 'admin';
  const detail = await invoices.detail(invoiceId).catch((error) => {
    view.innerHTML = `<div class="banner banner-error"><div><strong>无法打开发票</strong>${esc(
      error.message,
    )}</div></div>`;
    return null;
  });
  if (!detail) return;
  const projectList = (await projects.list(true)).items.filter((project) => project.status === 'active');

  const missingLabels = {
    invoiceType: '票种',
    invoiceNumber: '发票号码',
    issueDate: '开票日期',
    totalCents: '价税合计',
    sellerName: '销售方名称',
    buyerName: '购买方名称',
  };

  const conflictFields = Object.keys(detail.fieldConflicts ?? {});

  const projectOptions = `
    <option value="">未归类（收件箱）</option>
    ${projectList
      .map(
        (project) =>
          `<option value="${esc(project.id)}" ${project.id === detail.projectId ? 'selected' : ''}>${esc(
            project.name,
          )}</option>`,
      )
      .join('')}
  `;

  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title" style="display:flex;align-items:center;gap:10px">
          <a href="#/inbox" class="btn btn-sm btn-ghost" style="font-size:13px">← 返回</a>
          <span class="mono">${esc(detail.invoiceNumber ?? '（未识别票号）')}</span>
          ${badge(detail.recognitionStatus, detail.recognitionStatusLabel)}
          ${badge(detail.reimbursementStatus, detail.reimbursementStatusLabel)}
        </h1>
        <p class="page-sub">
          ${esc(detail.invoiceTypeLabel)} · 开票日期 ${esc(detail.issueDate ?? '—')} ·
          ${esc(detail.sellerName ?? '销售方未识别')}
        </p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${
          detail.recognitionStatus === 'failed' || detail.recognitionStatus === 'needs_review'
            ? '<button class="btn" id="retry">重新识别</button>'
            : ''
        }
        ${isAdmin ? '<button class="btn btn-danger" id="delete">删除</button>' : ''}
        <button class="btn" id="save">保存修改</button>
        <button class="btn btn-primary" id="confirm">确认入账</button>
      </div>
    </div>

    ${
      detail.recognitionError
        ? `<div class="banner banner-error" style="margin-bottom:14px">
            <div>
              <strong>识别未完成：${esc(detail.recognitionError.code ?? '')}</strong>
              ${esc(detail.recognitionError.message ?? '')}
              <div class="small" style="margin-top:4px">可直接在右侧手工填写后「确认入账」。</div>
            </div>
          </div>`
        : ''
    }
    ${
      detail.missingFields.length
        ? `<div class="banner banner-warn" style="margin-bottom:14px">
            <div><strong>待核对项</strong>缺少：${detail.missingFields
              .map((field) => esc(missingLabels[field] ?? field))
              .join('、')}。确认前请补齐必填字段。</div>
          </div>`
        : ''
    }
    ${
      conflictFields.length
        ? `<div class="banner banner-warn" style="margin-bottom:14px">
            <div><strong>识别值存在冲突</strong>${conflictFields
              .map((field) => esc(field))
              .join('、')}，请对照左侧原件确认。</div>
          </div>`
        : ''
    }
    ${
      detail.suspects.length
        ? `<div class="banner banner-warn" style="margin-bottom:14px">
            <div><strong>疑似重复</strong>同销方、同日期、同金额的其他发票：
              ${detail.suspects
                .map(
                  (item) =>
                    `<a href="#/invoices/${esc(item.id)}">${esc(item.invoiceNumber ?? item.id.slice(0, 8))}</a>`,
                )
                .join('、')}
              ，请确认是否重复报销。
            </div>
          </div>`
        : ''
    }

    <div class="detail-layout">
      <div class="pdf-panel">
        <div class="pdf-panel-head">
          <strong>${esc(detail.file?.originalName ?? '未找到原件')}</strong>
          <span class="spacer"></span>
          <a class="btn btn-sm btn-ghost" href="/api/invoices/${esc(detail.id)}/original" target="_blank" rel="noreferrer">新窗口打开</a>
          <a class="btn btn-sm btn-ghost" href="/api/invoices/${esc(detail.id)}/download">下载</a>
        </div>
        ${
          detail.file
            ? `<iframe src="/api/invoices/${esc(detail.id)}/original#navpanes=0&pagemode=none&zoom=page-width" title="发票原件预览"></iframe>`
            : '<div class="empty">原件缺失</div>'
        }
      </div>

      <div class="detail-side">
        <div class="panel">
          <div class="panel-head">
            <h2>票面字段</h2>
            <span class="spacer"></span>
            <span class="small muted">${esc(detail.recognitionSourceLabel ?? '未识别')}</span>
          </div>
          <div class="panel-body" style="padding-top:4px">
            <div class="field-row">
              <label for="f-invoiceType">票种</label>
              <div class="value">
                <select class="input" id="f-invoiceType" data-field="invoiceType">
                  ${ctx.meta.invoiceTypes
                    .map(
                      (type) =>
                        `<option value="${type.value}" ${type.value === detail.invoiceType ? 'selected' : ''}>${esc(
                          type.label,
                        )}</option>`,
                    )
                    .join('')}
                </select>
              </div>
            </div>
            ${fieldRow({
              label: '发票代码',
              name: 'invoiceCode',
              value: detail.invoiceCode,
              source: detail.fieldSources.invoiceCode,
              conflicts: detail.fieldConflicts,
              mono: true,
              placeholder: '数电票通常为空',
            })}
            ${fieldRow({
              label: '发票号码',
              name: 'invoiceNumber',
              value: detail.invoiceNumber,
              source: detail.fieldSources.invoiceNumber,
              conflicts: detail.fieldConflicts,
              mono: true,
            })}
            ${fieldRow({
              label: '开票日期',
              name: 'issueDate',
              value: detail.issueDate,
              source: detail.fieldSources.issueDate,
              conflicts: detail.fieldConflicts,
              type: 'date',
            })}
            ${fieldRow({
              label: '购买方名称',
              name: 'buyerName',
              value: detail.buyerName,
              source: detail.fieldSources.buyerName,
              conflicts: detail.fieldConflicts,
            })}
            ${fieldRow({
              label: '购买方税号',
              name: 'buyerTaxId',
              value: detail.buyerTaxId,
              source: detail.fieldSources.buyerTaxId,
              conflicts: detail.fieldConflicts,
              mono: true,
            })}
            ${fieldRow({
              label: '销售方名称',
              name: 'sellerName',
              value: detail.sellerName,
              source: detail.fieldSources.sellerName,
              conflicts: detail.fieldConflicts,
            })}
            ${fieldRow({
              label: '销售方税号',
              name: 'sellerTaxId',
              value: detail.sellerTaxId,
              source: detail.fieldSources.sellerTaxId,
              conflicts: detail.fieldConflicts,
              mono: true,
            })}
            ${fieldRow({
              label: '不含税金额',
              name: 'amountExclTax',
              value: yuanFromCents(detail.amountExclTaxCents),
              source: detail.fieldSources.amountExclTaxCents,
              conflicts: detail.fieldConflicts,
              type: 'number',
              placeholder: '元',
            })}
            ${fieldRow({
              label: '税额',
              name: 'tax',
              value: yuanFromCents(detail.taxCents),
              source: detail.fieldSources.taxCents,
              conflicts: detail.fieldConflicts,
              type: 'number',
              placeholder: '元',
            })}
            ${fieldRow({
              label: '价税合计',
              name: 'total',
              value: yuanFromCents(detail.totalCents),
              source: detail.fieldSources.totalCents,
              conflicts: detail.fieldConflicts,
              type: 'number',
              placeholder: '支持红字负数',
            })}
            ${fieldRow({
              label: '开票人',
              name: 'issuerName',
              value: detail.issuerName,
              source: detail.fieldSources.issuerName,
              conflicts: detail.fieldConflicts,
            })}
            <div class="field-row">
              <label for="f-remark">备注</label>
              <div class="value">
                <textarea class="textarea" id="f-remark" data-field="remark">${esc(detail.remark ?? '')}</textarea>
              </div>
            </div>
            <div class="field-row">
              <label for="f-project">归属项目</label>
              <div class="value" style="display:flex;gap:8px">
                <select class="input" id="f-project">${projectOptions}</select>
                <button class="btn btn-sm" id="assign-project">归类</button>
              </div>
            </div>
          </div>
        </div>

        ${
          detail.items.length
            ? `<div class="panel">
                <div class="panel-head"><h2>明细行</h2><span class="spacer"></span><span class="small muted">${detail.items.length} 行</span></div>
                <div class="table-wrap">
                  <table class="table">
                    <thead><tr><th>项目名称</th><th>规格</th><th>单位</th><th class="num">数量</th><th class="num">单价</th><th class="num">金额</th><th>税率</th></tr></thead>
                    <tbody>
                      ${detail.items
                        .map(
                          (item) => `<tr>
                            <td>${esc(item.name ?? '—')}</td>
                            <td>${esc(item.spec ?? '—')}</td>
                            <td>${esc(item.unit ?? '—')}</td>
                            <td class="num">${esc(item.quantityText ?? '—')}</td>
                            <td class="num">${esc(item.unitPriceText ?? '—')}</td>
                            <td class="num">${item.amountCents === null ? '—' : moneyText(item.amountCents)}</td>
                            <td>${esc(item.taxRateText ?? '—')}</td>
                          </tr>`,
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>
              </div>`
            : ''
        }

        <div class="panel">
          <div class="panel-head">
            <h2>报销与到账</h2>
            <span class="spacer"></span>
            ${badge(detail.reimbursementStatus, detail.reimbursementStatusLabel)}
          </div>
          <div class="panel-body">
            <div class="reimburse-grid">
              <div class="kv"><div class="k">票面价税合计</div><div class="v">${moneyText(detail.totalCents)}</div></div>
              <div class="kv"><div class="k">登记报销金额</div><div class="v">${moneyText(detail.reimbursedAmountCents)}</div></div>
              <div class="kv"><div class="k">报销日期</div><div class="v" style="font-size:14px">${esc(detail.reimbursementDate ?? '—')}</div></div>
              <div class="kv"><div class="k">实际到账</div><div class="v">${moneyText(detail.arrivedAmountCents)}</div></div>
              <div class="kv"><div class="k">到账日期</div><div class="v" style="font-size:14px">${esc(detail.arrivalDate ?? '—')}</div></div>
              <div class="kv"><div class="k">待到账</div><div class="v">${moneyText(
                detail.reimbursementStatus === 'reimbursed' ? detail.reimbursedAmountCents : 0,
              )}</div></div>
            </div>
            <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
              ${
                detail.reimbursementStatus === 'unreimbursed'
                  ? '<button class="btn btn-accent" id="reimburse">登记报销</button>'
                  : ''
              }
              ${
                detail.reimbursementStatus === 'reimbursed'
                  ? '<button class="btn btn-accent" id="arrive">登记到账</button>'
                  : ''
              }
              ${
                detail.reimbursementStatus !== 'unreimbursed'
                  ? '<button class="btn" id="edit-reimburse">纠正金额/日期</button><button class="btn btn-ghost" id="reset-reimburse">撤销报销状态</button>'
                  : ''
              }
            </div>
            <p class="small muted" style="margin:12px 0 0">
              已报销 = 已登记报销、待到账；已到账 = 实际到账完成。金额与日期都可纠正，变更会记录操作人。
            </p>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><h2>操作记录</h2></div>
          <div class="panel-body">
            <ul class="timeline">
              ${detail.events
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
      </div>
    </div>
  `;

  const $ = (selector) => view.querySelector(selector);

  function collectPatch() {
    const read = (field) => {
      const element = view.querySelector(`[data-field="${field}"]`);
      return element ? element.value.trim() : '';
    };
    return {
      invoiceType: read('invoiceType') || null,
      invoiceCode: read('invoiceCode') || null,
      invoiceNumber: read('invoiceNumber') || null,
      issueDate: read('issueDate') || null,
      buyerName: read('buyerName') || null,
      buyerTaxId: read('buyerTaxId') || null,
      sellerName: read('sellerName') || null,
      sellerTaxId: read('sellerTaxId') || null,
      amountExclTaxCents: centsFromYuan(read('amountExclTax'), '不含税金额'),
      taxCents: centsFromYuan(read('tax'), '税额'),
      totalCents: centsFromYuan(read('total'), '价税合计'),
      remark: read('remark') || null,
      issuerName: read('issuerName') || null,
    };
  }

  async function run(action, successMessage) {
    try {
      await action();
      if (successMessage) toast(successMessage);
      await renderDetail(view, ctx, invoiceId);
      return true;
    } catch (error) {
      toast(error.message, 'error');
      return false;
    }
  }

  $('#save').addEventListener('click', () => {
    void run(async () => invoices.update(invoiceId, collectPatch()), '已保存');
  });

  $('#confirm').addEventListener('click', () => {
    void run(async () => invoices.confirm(invoiceId, collectPatch()), '已确认入账');
  });

  $('#assign-project').addEventListener('click', () => {
    const projectId = $('#f-project').value || null;
    void run(async () => invoices.assignProject([invoiceId], projectId), '已更新归属');
  });

  const retry = $('#retry');
  if (retry) {
    retry.addEventListener('click', async () => {
      await run(async () => invoices.retry(invoiceId), '已重新排队识别');
    });
  }

  const deleteButton = $('#delete');
  if (deleteButton) {
    deleteButton.addEventListener('click', async () => {
      if (!confirm('删除后不可恢复，确定删除该发票及原件？')) return;
      try {
        await invoices.remove(invoiceId);
        toast('已删除');
        location.hash = '#/inbox';
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  }

  const reimburseButton = $('#reimburse');
  if (reimburseButton) {
    reimburseButton.addEventListener('click', () => {
      openFormDialog({
        title: '登记报销',
        submitLabel: '登记报销',
        fields: [
          {
            name: 'amount',
            label: '报销金额（元）',
            type: 'number',
            step: '0.01',
            value: yuanFromCents(detail.totalCents ?? 0),
          },
          { name: 'date', label: '报销日期', type: 'date', value: todayIso() },
        ],
        onSubmit: async (values) => {
          await invoices.reimbursement(invoiceId, {
            status: 'reimbursed',
            reimbursedAmountCents: centsFromYuan(values.amount, '报销金额'),
            reimbursementDate: values.date,
          });
          toast('已登记报销');
          await renderDetail(view, ctx, invoiceId);
        },
      });
    });
  }

  const arriveButton = $('#arrive');
  if (arriveButton) {
    arriveButton.addEventListener('click', () => {
      openFormDialog({
        title: '登记到账',
        submitLabel: '登记到账',
        fields: [
          {
            name: 'amount',
            label: '实际到账金额（元）',
            type: 'number',
            step: '0.01',
            value: yuanFromCents(detail.reimbursedAmountCents ?? detail.totalCents ?? 0),
          },
          { name: 'date', label: '到账日期', type: 'date', value: todayIso() },
        ],
        onSubmit: async (values) => {
          await invoices.reimbursement(invoiceId, {
            status: 'received',
            arrivedAmountCents: centsFromYuan(values.amount, '实际到账金额'),
            arrivalDate: values.date,
          });
          toast('已登记到账');
          await renderDetail(view, ctx, invoiceId);
        },
      });
    });
  }

  const editReimburseButton = $('#edit-reimburse');
  if (editReimburseButton) {
    editReimburseButton.addEventListener('click', () => {
      openFormDialog({
        title: '纠正报销与到账信息',
        submitLabel: '保存',
        fields: [
          {
            name: 'amount',
            label: '报销金额（元）',
            type: 'number',
            step: '0.01',
            value: yuanFromCents(detail.reimbursedAmountCents ?? detail.totalCents ?? 0),
          },
          {
            name: 'reimbursementDate',
            label: '报销日期',
            type: 'date',
            value: detail.reimbursementDate ?? todayIso(),
          },
          {
            name: 'arrivedAmount',
            label: '实际到账金额（元）',
            type: 'number',
            step: '0.01',
            value: yuanFromCents(detail.arrivedAmountCents ?? detail.reimbursedAmountCents ?? 0),
          },
          {
            name: 'arrivalDate',
            label: '到账日期',
            type: 'date',
            value: detail.arrivalDate ?? todayIso(),
          },
        ],
        onSubmit: async (values) => {
          await invoices.reimbursement(invoiceId, {
            status: detail.reimbursementStatus,
            reimbursedAmountCents: centsFromYuan(values.amount, '报销金额'),
            reimbursementDate: values.reimbursementDate,
            ...(detail.reimbursementStatus === 'received'
              ? {
                  arrivedAmountCents: centsFromYuan(values.arrivedAmount, '实际到账金额'),
                  arrivalDate: values.arrivalDate,
                }
              : {}),
          });
          toast('已更新');
          await renderDetail(view, ctx, invoiceId);
        },
      });
    });
  }

  const resetReimburseButton = $('#reset-reimburse');
  if (resetReimburseButton) {
    resetReimburseButton.addEventListener('click', async () => {
      if (!confirm('撤销后将清空报销与到账记录，确定继续？')) return;
      await run(
        async () => invoices.reimbursement(invoiceId, { status: 'unreimbursed' }),
        '已撤销报销状态',
      );
    });
  }
}
