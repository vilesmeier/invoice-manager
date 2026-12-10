import { invoices, projects } from '../api.js';
import {
  centsFromYuan,
  copyText,
  esc,
  formatBytes,
  formatDateTime,
  moneyText,
  toast,
  todayIso,
  yuanFromCents,
} from '../util.js';
import {
  confirmDialog,
  icon,
  openDialog,
  openFormDialog,
  setButtonBusy,
  sourceChip,
  statusBadge,
} from '../ui.js';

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
  reimbursement_updated: '更新报销 / 到账',
  batch_reimbursement_registered: '报销批次登记',
};

const MISSING_LABELS = {
  invoiceType: '票种',
  invoiceNumber: '发票号码',
  issueDate: '开票日期',
  totalCents: '价税合计',
  sellerName: '销售方名称',
  buyerName: '购买方名称',
};

const FIELD_LABELS = {
  invoiceType: '票种',
  invoiceCode: '发票代码',
  invoiceNumber: '发票号码',
  issueDate: '开票日期',
  buyerName: '购买方名称',
  buyerTaxId: '购买方税号',
  sellerName: '销售方名称',
  sellerTaxId: '销售方税号',
  amountExclTaxCents: '不含税金额',
  taxCents: '税额',
  totalCents: '价税合计',
  remark: '备注',
  issuerName: '开票人',
};

const REQUIRED_FIELDS = ['invoiceType', 'invoiceNumber', 'issueDate', 'totalCents', 'sellerName'];

function backContext(from) {
  if (from?.startsWith('project:')) {
    return { href: `#/projects/${esc(from.slice(8))}`, label: '返回项目台账' };
  }
  if (from?.startsWith('batch:')) {
    return { href: `#/batches/${esc(from.slice(6))}`, label: '返回报销批次' };
  }
  return { href: '#/inbox', label: '返回台账' };
}

function fieldRow(options) {
  const {
    label,
    name,
    value,
    source,
    conflicts,
    type = 'text',
    placeholder = '',
    mono = false,
    missing = false,
    required = false,
    control = null,
    hint = '',
    prefix = '',
    textarea = false,
    className = '',
  } = options;
  const conflictList = conflicts?.[name];
  const controlHtml =
    control ??
    (textarea
      ? `<textarea class="textarea" id="f-${name}" data-field="${name}" placeholder="${esc(
          placeholder,
        )}">${esc(value ?? '')}</textarea>`
      : `<input class="input ${mono ? 'mono' : ''} ${missing ? 'is-invalid' : ''}" id="f-${name}" data-field="${name}"
          type="${type}" value="${esc(value ?? '')}" placeholder="${esc(placeholder)}"
          inputmode="${prefix ? 'decimal' : 'text'}" autocomplete="off" />`);
  return `<div class="field-row ${className}" data-field-row="${name}">
    <div class="field-row-label"><label for="f-${name}">${esc(label)}${
      required ? '<span class="req" title="必填">*</span>' : ''
    }</label></div>
    <div class="field-row-value">
      ${
        prefix
          ? `<div class="amount-input-row"><span class="currency">${esc(prefix)}</span>${controlHtml}</div>`
          : controlHtml
      }
      <div class="field-meta">
        ${source ? sourceChip(source) : ''}
        ${missing ? '<span class="field-missing">缺少必填值</span>' : ''}
        ${hint ? `<span class="field-hint">${esc(hint)}</span>` : ''}
      </div>
      ${
        conflictList?.length
          ? `<div class="field-conflict">
              <div>识别结果存在差异，请对照原件：</div>
              <div class="conflict-candidates">
                ${conflictList
                  .map(
                    (candidate) =>
                      `<button class="candidate-chip" type="button" data-candidate="${esc(
                        candidate,
                      )}" data-target="f-${name}">${esc(candidate)}</button>`,
                  )
                  .join('')}
              </div>
            </div>`
          : ''
      }
    </div>
  </div>`;
}

function amountHint(value) {
  if (value?.startsWith('-')) return '红字发票，金额为负';
  return '';
}

function notice(kind, iconName, title, bodyHtml, actions = '') {
  return `<div class="notice notice-${kind}">${icon(iconName, 16)}<div>
    <strong>${esc(title)}</strong>
    <div>${bodyHtml}</div>
    ${actions ? `<div class="notice-actions">${actions}</div>` : ''}
  </div></div>`;
}

export async function renderDetail(view, ctx, invoiceId, options = {}) {
  let detail;
  try {
    detail = await invoices.detail(invoiceId);
  } catch (error) {
    view.innerHTML = `<div class="standalone-state">
      <div class="empty-icon danger">${icon('alert-circle', 24)}</div>
      <h1>无法打开发票</h1>
      <p>${esc(error.message)}</p>
      <div class="state-actions">
        <a class="btn" href="#/inbox">${icon('arrow-left', 15)}返回台账</a>
        <button class="btn btn-primary" type="button" id="detail-retry">${icon('refresh', 15)}重试</button>
      </div>
    </div>`;
    view.querySelector('#detail-retry')?.addEventListener('click', () =>
      void renderDetail(view, ctx, invoiceId, options),
    );
    return;
  }

  let projectList = [];
  try {
    projectList = (await projects.list(true)).items;
  } catch {
    projectList = [];
  }
  const isAdmin = ctx.me.user.role === 'admin';
  const mobilePanel = options.mobilePanel === 'original' ? 'original' : 'fields';
  const back = backContext(options.from ?? '');
  const conflicts = detail.fieldConflicts ?? {};
  const conflictFields = Object.keys(conflicts);
  const missingFields = detail.missingFields ?? [];
  const suspects = detail.suspects ?? [];
  const confirmed = detail.recognitionStatus === 'confirmed';
  const pendingRecognition = ['pending', 'recognizing'].includes(detail.recognitionStatus);
  const canRetry = ['failed', 'needs_review'].includes(detail.recognitionStatus);
  const reimbursementStatus = detail.reimbursementStatus;
  const registeredCents =
    reimbursementStatus === 'reimbursed' || reimbursementStatus === 'received'
      ? detail.reimbursedAmountCents ?? 0
      : 0;
  const arrivedCents =
    reimbursementStatus === 'reimbursed' || reimbursementStatus === 'received'
      ? detail.arrivedAmountCents ?? 0
      : 0;
  const pendingCents = Math.max(registeredCents - arrivedCents, 0);
  const currentProject = projectList.find((project) => project.id === detail.projectId);
  const projectOptions = [
    `<option value="">未归类（收件箱）</option>`,
    ...projectList
      .filter((project) => project.status === 'active' || project.id === detail.projectId)
      .map(
        (project) =>
          `<option value="${esc(project.id)}" ${detail.projectId === project.id ? 'selected' : ''}>${esc(
            project.name,
          )}${project.status === 'archived' ? '（已归档）' : ''}</option>`,
      ),
  ].join('');
  const source = detail.recognitionSource;
  const itemCount = detail.items.length;
  const missingText = missingFields.map((field) => MISSING_LABELS[field] ?? field).join('、');
  const hasNotice = Boolean(detail.recognitionError || missingFields.length || conflictFields.length || suspects.length || pendingRecognition);
  const fromParam = options.from ? `?from=${encodeURIComponent(options.from)}` : '';

  const missingNotice = missingFields.length
    ? notice(
        'warn',
        'alert',
        '还有必填字段没有值',
        `缺少：${esc(missingText)}。补齐后可以确认入账。`,
        `<button class="btn btn-sm" type="button" id="focus-missing">${icon('edit', 13)}定位到缺失字段</button>`,
      )
    : '';
  const conflictNotice = conflictFields.length
    ? notice(
        'warn',
        'alert',
        '识别值存在差异',
        `${conflictFields
          .map((field) => `<strong>${esc(FIELD_LABELS[field] ?? field)}</strong>`)
          .join('、')} 有多个候选值。字段旁的候选来源可以直接采用，也可以手工修正。`,
        `<button class="btn btn-sm" type="button" id="focus-conflict">${icon('arrow-down-left', 13)}查看冲突字段</button>`,
      )
    : '';
  const suspectNotice = suspects.length
    ? notice(
        'warn',
        'copy',
        '疑似重复票据',
        `同销售方、同日期、同金额的票据有 ${suspects.length} 张，请确认是否重复报销：
          ${suspects
            .map(
              (item) =>
                `<a class="invoice-link" href="#/invoices/${esc(item.id)}?from=${encodeURIComponent(
                  options.from || 'inbox',
                )}">${esc(item.invoiceNumber ?? item.id.slice(0, 8))}</a>（${moneyText(
                  item.totalCents,
                )}）`,
            )
            .join('、')}`,
        '',
      )
    : '';
  const recognitionNotice = detail.recognitionError
    ? notice(
        'danger',
        'alert-circle',
        `识别未完成${detail.recognitionError.code ? `：${detail.recognitionError.code}` : ''}`,
        `${esc(detail.recognitionError.message ?? '识别服务没有返回可用文本')}
         <br /><span class="muted">可以直接在下方手工补录票面字段，再确认入账。</span>`,
        canRetry
          ? `<button class="btn btn-sm" type="button" id="retry-recognition">${icon('refresh', 13)}重新识别</button>`
          : '',
      )
    : '';
  const pendingNotice = pendingRecognition
    ? notice(
        'info',
        'clock',
        detail.recognitionStatusLabel,
        '识别任务正在处理，本页字段可能稍后更新。可先查看原件，识别完成后刷新。',
        `<button class="btn btn-sm" type="button" id="refresh-detail">${icon('refresh', 13)}刷新状态</button>`,
      )
    : '';
  const confirmedNotice = confirmed
    ? notice(
        'success',
        'check-circle',
        '已确认入账',
        `字段修改会保留人工来源，并记入操作记录。${
          detail.confirmedAt ? `确认时间 ${esc(formatDateTime(detail.confirmedAt))}。` : ''
        }`,
      )
    : '';

  view.innerHTML = `
    <div class="page detail-page">
      <a class="back-link" href="${back.href}">${icon('arrow-left', 15)}${esc(back.label)}</a>

      <header class="detail-top">
        <div class="detail-title-row">
          <div class="detail-title-main">
            <div class="eyebrow">发票核对</div>
            <div class="invoice-title">
              <span class="invoice-number-text">${esc(detail.invoiceNumber ?? '未识别票号')}</span>
              ${
                detail.invoiceNumber
                  ? `<button class="copy-btn" type="button" id="copy-number" aria-label="复制票号" title="复制票号">${icon(
                      'copy',
                      15,
                    )}</button>`
                  : ''
              }
              ${statusBadge(detail.recognitionStatus, detail.recognitionStatusLabel)}
              ${statusBadge(detail.reimbursementStatus, detail.reimbursementStatusLabel)}
            </div>
            <div class="detail-subline">
              <span>${esc(detail.invoiceTypeLabel)}</span>
              <span class="dot"></span>
              <span>开票 ${esc(detail.issueDate ?? '未识别')}</span>
              <span class="dot"></span>
              <span>${esc(detail.sellerName ?? '销售方未识别')}</span>
              <span class="dot"></span>
              <span>${esc(detail.sourceLabel ?? '上传')}</span>
            </div>
          </div>
          <div class="detail-actions">
            ${canRetry ? `<button class="btn" type="button" id="retry-recognition">${icon('refresh', 15)}重新识别</button>` : ''}
            ${
              !confirmed
                ? `<button class="btn btn-primary" type="button" id="confirm-top">${icon('check', 15)}确认并入账</button>`
                : `<button class="btn btn-primary" type="button" id="save-top">${icon('check', 15)}保存修改</button>`
            }
            ${
              isAdmin
                ? `<div class="more-wrap">
                    <button class="btn btn-ghost" type="button" id="detail-more" aria-haspopup="menu" aria-expanded="false">${icon(
                      'more-horizontal',
                      17,
                    )}<span class="sr-only">更多操作</span></button>
                    <div class="detail-more-menu" id="detail-more-menu" role="menu" hidden>
                      <button type="button" id="delete-invoice" role="menuitem">${icon('trash', 14)}删除发票</button>
                    </div>
                  </div>`
                : ''
            }
          </div>
        </div>
      </header>

      <div class="detail-meta-panel" aria-label="发票元数据">
        <div class="detail-meta-item"><div class="k">票种</div><div class="v">${esc(
          detail.invoiceTypeLabel,
        )}</div></div>
        <div class="detail-meta-item"><div class="k">开票日期</div><div class="v">${esc(
          detail.issueDate ?? '—',
        )}</div></div>
        <div class="detail-meta-item"><div class="k">当前项目</div><div class="v">${esc(
          detail.projectName ?? '收件箱（未归类）',
        )}</div></div>
        <div class="detail-meta-item"><div class="k">识别来源</div><div class="v">${esc(
          detail.recognitionSourceLabel ?? '尚未识别',
        )}</div></div>
      </div>

      <div class="review-notices">
        ${pendingNotice}
        ${recognitionNotice}
        ${missingNotice}
        ${conflictNotice}
        ${suspectNotice}
        ${confirmedNotice}
        ${
          !hasNotice && !confirmed
            ? notice(
                'info',
                'info',
                '字段看起来完整',
                '请对照左侧原件核对票号、日期、双方名称和价税合计，确认后即可进入报销流程。',
              )
            : ''
        }
      </div>

      <div class="mobile-panel-switch" role="group" aria-label="切换原件与核对字段">
        <button class="panel-switch-btn ${mobilePanel === 'original' ? 'is-active' : ''}" type="button"
          data-panel="original" aria-pressed="${mobilePanel === 'original'}">${icon('file', 14)}查看原件</button>
        <button class="panel-switch-btn ${mobilePanel === 'fields' ? 'is-active' : ''}" type="button"
          data-panel="fields" aria-pressed="${mobilePanel === 'fields'}">${icon('edit', 14)}核对字段</button>
      </div>

      <div class="detail-layout show-${mobilePanel}" id="detail-layout">
        <section class="doc-panel" aria-label="发票原件">
          <div class="doc-head">
            <div class="doc-name">${icon('file', 15)}<span title="${esc(
              detail.file?.originalName ?? '原件缺失',
            )}">${esc(detail.file?.originalName ?? '原件缺失')}</span></div>
            <div class="doc-actions">
              ${
                detail.file
                  ? `<a class="icon-btn" href="/api/invoices/${esc(detail.id)}/download" aria-label="下载原件" title="下载原件">${icon(
                      'download',
                      15,
                    )}</a>
                     <a class="icon-btn" href="/api/invoices/${esc(detail.id)}/original" target="_blank" rel="noreferrer" aria-label="新窗口打开原件" title="新窗口打开">${icon(
                       'external',
                       15,
                     )}</a>`
                  : ''
              }
            </div>
          </div>
          ${
            detail.file
              ? `<iframe class="doc-frame" src="/api/invoices/${esc(
                  detail.id,
                )}/original#navpanes=0&pagemode=none&zoom=page-width" title="发票原件预览：${esc(
                  detail.file.originalName,
                )}"></iframe>`
              : `<div class="doc-placeholder">${icon('file', 30)}<strong>原件缺失</strong><span>数据库没有关联文件，仍可手工补录票面字段。</span></div>`
          }
        </section>

        <div class="review-panel">
          <section class="field-panel" aria-labelledby="fields-title">
            <div class="field-panel-head">
              <h2 id="fields-title">票面字段</h2>
              <span class="field-meta">
                ${sourceChip(source)}
                <span class="small muted" id="dirty-indicator" hidden>有未保存修改</span>
              </span>
              <div class="badge-line">
                ${conflictFields.length ? `<span class="status status-warn"><span class="status-dot"></span>${conflictFields.length} 项冲突</span>` : ''}
                ${missingFields.length ? `<span class="status status-warn"><span class="status-dot"></span>${missingFields.length} 项缺失</span>` : ''}
                ${
                  detail.file?.pageCount
                    ? `<span class="small muted">${esc(String(detail.file.pageCount))} 页 · ${formatBytes(
                        detail.file.sizeBytes,
                      )}</span>`
                    : ''
                }
              </div>
            </div>
            <div class="field-panel-body">
              <div class="form-error" id="form-error" role="alert" hidden></div>
              <form id="invoice-form" novalidate>
                <div class="form-section">
                  <div class="form-section-title">${icon('receipt', 12)}票面信息</div>
                  ${fieldRow({
                    label: '票种',
                    name: 'invoiceType',
                    source: detail.fieldSources.invoiceType,
                    missing: missingFields.includes('invoiceType'),
                    required: true,
                    control: `<select class="select" id="f-invoiceType" data-field="invoiceType">
                      ${ctx.meta.invoiceTypes
                        .map(
                          (type) =>
                            `<option value="${esc(type.value)}" ${
                              detail.invoiceType === type.value ? 'selected' : ''
                            }>${esc(type.label)}</option>`,
                        )
                        .join('')}
                    </select>`,
                  })}
                  ${fieldRow({
                    label: '发票代码',
                    name: 'invoiceCode',
                    value: detail.invoiceCode,
                    source: detail.fieldSources.invoiceCode,
                    conflicts,
                    mono: true,
                    placeholder: '数电票通常为空',
                  })}
                  ${fieldRow({
                    label: '发票号码',
                    name: 'invoiceNumber',
                    value: detail.invoiceNumber,
                    source: detail.fieldSources.invoiceNumber,
                    conflicts,
                    missing: missingFields.includes('invoiceNumber'),
                    required: true,
                    mono: true,
                    placeholder: '保留完整位数与前导零',
                  })}
                  ${fieldRow({
                    label: '开票日期',
                    name: 'issueDate',
                    value: detail.issueDate,
                    source: detail.fieldSources.issueDate,
                    conflicts,
                    missing: missingFields.includes('issueDate'),
                    required: true,
                    type: 'date',
                  })}
                </div>

                <div class="form-section">
                  <div class="form-section-title">${icon('users', 12)}购销双方</div>
                  ${fieldRow({
                    label: '购买方名称',
                    name: 'buyerName',
                    value: detail.buyerName,
                    source: detail.fieldSources.buyerName,
                    conflicts,
                    missing: missingFields.includes('buyerName'),
                  })}
                  ${fieldRow({
                    label: '购买方税号',
                    name: 'buyerTaxId',
                    value: detail.buyerTaxId,
                    source: detail.fieldSources.buyerTaxId,
                    conflicts,
                    mono: true,
                  })}
                  ${fieldRow({
                    label: '销售方名称',
                    name: 'sellerName',
                    value: detail.sellerName,
                    source: detail.fieldSources.sellerName,
                    conflicts,
                    missing: missingFields.includes('sellerName'),
                    required: true,
                  })}
                  ${fieldRow({
                    label: '销售方税号',
                    name: 'sellerTaxId',
                    value: detail.sellerTaxId,
                    source: detail.fieldSources.sellerTaxId,
                    conflicts,
                    mono: true,
                  })}
                </div>

                <div class="form-section">
                  <div class="form-section-title">${icon('banknote', 12)}金额（元）</div>
                  ${fieldRow({
                    label: '不含税金额',
                    name: 'amountExclTax',
                    value: yuanFromCents(detail.amountExclTaxCents),
                    source: detail.fieldSources.amountExclTaxCents,
                    conflicts,
                    prefix: '¥',
                    className: 'amount-field',
                    placeholder: '0.00',
                  })}
                  ${fieldRow({
                    label: '税额',
                    name: 'tax',
                    value: yuanFromCents(detail.taxCents),
                    source: detail.fieldSources.taxCents,
                    conflicts,
                    prefix: '¥',
                    className: 'amount-field',
                    placeholder: '0.00',
                  })}
                  ${fieldRow({
                    label: '价税合计',
                    name: 'total',
                    value: yuanFromCents(detail.totalCents),
                    source: detail.fieldSources.totalCents,
                    conflicts,
                    missing: missingFields.includes('totalCents'),
                    required: true,
                    prefix: '¥',
                    className: 'amount-field total-field',
                    hint: amountHint(yuanFromCents(detail.totalCents)),
                    placeholder: '支持红字负数',
                  })}
                  ${
                    suspects.length
                      ? `<div class="field-conflict field-conflict-inline">
                          疑似与 ${suspects
                            .map(
                              (item) =>
                                `<a href="#/invoices/${esc(item.id)}?from=${encodeURIComponent(
                                  options.from || 'inbox',
                                )}">${esc(item.invoiceNumber ?? item.id.slice(0, 8))}</a>`,
                            )
                            .join('、')} 重复，请核对票号与金额。
                        </div>`
                      : ''
                  }
                </div>

                <div class="form-section">
                  <div class="form-section-title">${icon('edit', 12)}其他信息</div>
                  ${fieldRow({
                    label: '开票人',
                    name: 'issuerName',
                    value: detail.issuerName,
                    source: detail.fieldSources.issuerName,
                    conflicts,
                  })}
                  ${fieldRow({
                    label: '备注',
                    name: 'remark',
                    value: detail.remark,
                    textarea: true,
                    placeholder: '内部备注不会写回原件',
                  })}
                  <div class="field-row">
                    <div class="field-row-label"><label for="f-project">归属项目</label></div>
                    <div class="field-row-value">
                      <div class="form-row">
                        <select class="select" id="f-project">${projectOptions}</select>
                        <button class="btn" type="button" id="assign-project">${icon('folder', 14)}归类</button>
                      </div>
                      <div class="field-meta"><span class="field-hint">归类是独立操作，不会和其他字段一起保存</span></div>
                    </div>
                  </div>
                </div>
              </form>
            </div>
            <div class="form-save-bar">
              <span class="note">保存只更新字段；确认后才进入报销流程。</span>
              <div class="actions">
                <button class="btn" type="button" id="save-fields">保存修改</button>
                ${
                  !confirmed
                    ? `<button class="btn btn-primary" type="button" id="confirm-fields">${icon(
                        'check',
                        14,
                      )}确认并入账</button>`
                    : ''
                }
              </div>
            </div>
          </section>

          ${
            itemCount
              ? `<section class="panel line-items-panel" aria-labelledby="items-title">
                  <div class="panel-head">
                    <h2 id="items-title">明细行</h2>
                    <span class="status status-neutral"><span class="status-dot"></span>${itemCount} 行</span>
                    <span class="spacer"></span>
                    <span class="small muted">金额以票面识别值为准</span>
                  </div>
                  <div class="table-wrap">
                    <table class="table line-items-table">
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
                              <td class="num amount">${moneyText(item.amountCents)}</td>
                              <td>${esc(item.taxRateText ?? '—')}</td>
                            </tr>`,
                          )
                          .join('')}
                      </tbody>
                    </table>
                  </div>
                </section>`
              : ''
          }

          <section class="settlement-panel" aria-labelledby="settlement-title">
            <div class="settlement-head">
              <h2 id="settlement-title">报销与到账</h2>
              ${statusBadge(detail.reimbursementStatus, detail.reimbursementStatusLabel)}
              <span class="spacer"></span>
              <span class="small muted">金额口径与项目、批次一致</span>
            </div>
            <div class="settlement-body">
              <div class="money-grid">
                <div class="money-cell"><div class="k">票面价税合计</div><div class="v">${moneyText(
                  detail.totalCents,
                )}</div></div>
                <div class="money-cell"><div class="k">登记报销金额</div><div class="v">${moneyText(
                  registeredCents,
                )}</div></div>
                <div class="money-cell is-pending"><div class="k">待到账</div><div class="v">${moneyText(
                  pendingCents,
                )}</div></div>
                <div class="money-cell is-arrived"><div class="k">实际到账</div><div class="v">${moneyText(
                  arrivedCents,
                )}</div></div>
              </div>
              <div class="settle-steps" aria-label="报销流程">
                <span class="settle-step ${confirmed ? 'is-done' : 'is-current'}"><span class="n">1</span>核对确认</span>
                <span class="settle-arrow"></span>
                <span class="settle-step ${registeredCents ? 'is-done' : confirmed ? 'is-current' : ''}"><span class="n">2</span>登记报销</span>
                <span class="settle-arrow"></span>
                <span class="settle-step ${arrivedCents && !pendingCents ? 'is-done' : registeredCents ? 'is-current' : ''}"><span class="n">3</span>登记到账</span>
              </div>
              <div class="settlement-actions">
                ${
                  !confirmed
                    ? `<span class="small muted">确认入账后才能登记报销。</span>`
                    : reimbursementStatus === 'unreimbursed'
                      ? `<button class="btn btn-primary" type="button" id="register-reimbursement">${icon(
                          'banknote',
                          14,
                        )}登记报销</button>`
                      : reimbursementStatus === 'reimbursed'
                        ? `<button class="btn btn-primary" type="button" id="register-arrival">${icon(
                            'wallet',
                            14,
                          )}${arrivedCents > 0 ? '更新到账' : '登记到账'}</button>
                           <button class="btn" type="button" id="edit-reimbursement">更正报销信息</button>
                           <button class="btn btn-ghost" type="button" id="undo-reimbursement">撤销报销</button>`
                        : `<button class="btn" type="button" id="edit-reimbursement">更正报销与到账</button>
                           <button class="btn btn-ghost" type="button" id="undo-arrival">撤销到账</button>`
                }
              </div>
              <p class="settlement-note">
                已报销表示已登记报销、尚未结清；部分到账会显示实际到账与待到账差额。所有变更记录操作人与时间。
              </p>
            </div>
          </section>

          <section class="panel" aria-labelledby="events-title">
            <div class="panel-head"><h2 id="events-title">操作记录</h2><span class="spacer"></span><span class="small muted">${detail.events.length} 条</span></div>
            <div class="panel-body">
              ${
                detail.events.length
                  ? `<ul class="timeline">
                      ${detail.events
                        .slice()
                        .reverse()
                        .map(
                          (event) => `<li>
                            ${esc(ACTION_LABELS[event.action] ?? event.action)}
                            <span class="actor">· ${esc(event.actorName ?? '系统')}</span>
                            <span class="when">${esc(formatDateTime(event.createdAt))}</span>
                          </li>`,
                        )
                        .join('')}
                    </ul>`
                  : '<p class="small muted">还没有操作记录。</p>'
              }
            </div>
          </section>
        </div>
      </div>
    </div>
  `;

  const $ = (selector) => view.querySelector(selector);
  const detailContext = options.from || 'inbox';

  function markDirty() {
    const indicator = $('#dirty-indicator');
    if (indicator) indicator.hidden = false;
  }

  function showFormError(message) {
    const box = $('#form-error');
    box.textContent = message;
    box.hidden = false;
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function clearFormError() {
    const box = $('#form-error');
    if (box) box.hidden = true;
  }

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

  async function refresh({ keepScroll = true } = {}) {
    const scrollY = window.scrollY;
    const panel = view.querySelector('.panel-switch-btn.is-active')?.dataset.panel ?? mobilePanel;
    await renderDetail(view, ctx, invoiceId, { from: detailContext, mobilePanel: panel });
    if (keepScroll) window.scrollTo({ top: scrollY, behavior: 'instant' });
  }

  async function saveFields({ confirm = false } = {}) {
    clearFormError();
    const buttons = [$('#save-fields'), $('#save-top'), $('#confirm-fields'), $('#confirm-top')].filter(Boolean);
    buttons.forEach((button) => (button.disabled = true));
    try {
      const patch = collectPatch();
      if (confirm) await invoices.confirm(invoiceId, patch);
      else await invoices.update(invoiceId, patch);
      toast(confirm ? '已确认入账' : '票面字段已保存');
      await refresh();
    } catch (error) {
      showFormError(error.message);
      toast(error.message, 'error');
      buttons.forEach((button) => (button.disabled = false));
    }
  }

  const copyButton = $('#copy-number');
  if (copyButton) {
    copyButton.addEventListener('click', async () => {
      try {
        await copyText(detail.invoiceNumber);
        copyButton.classList.add('is-done');
        copyButton.innerHTML = icon('check', 15);
        copyButton.setAttribute('aria-label', '票号已复制');
        toast('票号已复制');
        setTimeout(() => {
          copyButton.classList.remove('is-done');
          copyButton.innerHTML = icon('copy', 15);
          copyButton.setAttribute('aria-label', '复制票号');
        }, 1800);
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  }

  view.querySelectorAll('[data-candidate]').forEach((button) => {
    button.addEventListener('click', () => {
      const target = view.querySelector(`#${CSS.escape(button.dataset.target)}`);
      if (!target) return;
      if (target.type === 'date') {
        const match = button.dataset.candidate.match(/\d{4}-\d{2}-\d{2}/);
        target.value = match?.[0] ?? button.dataset.candidate;
      } else {
        target.value = button.dataset.candidate;
      }
      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.focus();
      markDirty();
    });
  });

  view.querySelectorAll('input, textarea, select').forEach((input) => {
    input.addEventListener('input', markDirty);
    input.addEventListener('change', markDirty);
  });

  $('#save-fields')?.addEventListener('click', () => void saveFields());
  $('#save-top')?.addEventListener('click', () => void saveFields());
  $('#confirm-fields')?.addEventListener('click', () => void saveFields({ confirm: true }));
  $('#confirm-top')?.addEventListener('click', () => void saveFields({ confirm: true }));

  $('#focus-missing')?.addEventListener('click', () => {
    const first = missingFields[0];
    const input = first ? view.querySelector(`[data-field="${first === 'totalCents' ? 'total' : first}"]`) : null;
    input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    input?.focus({ preventScroll: true });
  });
  $('#focus-conflict')?.addEventListener('click', () => {
    const first = conflictFields[0];
    const input = first ? view.querySelector(`[data-field-row="${first}"]`) : null;
    input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  $('#refresh-detail')?.addEventListener('click', () => void refresh());
  $('#retry-recognition')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '重新识别这张发票？',
      body: '系统会重新读取原件并更新字段。人工修改过的字段会保留，新识别值与现有值不同时会进入冲突提示。',
      confirmLabel: '重新识别',
    });
    if (!ok) return;
    try {
      await invoices.retry(invoiceId);
      toast('已重新排队识别');
      await refresh();
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  view.querySelectorAll('[data-panel]').forEach((button) => {
    button.addEventListener('click', () => {
      const layout = $('#detail-layout');
      const panel = button.dataset.panel;
      view.querySelectorAll('.panel-switch-btn').forEach((item) => {
        const active = item.dataset.panel === panel;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-pressed', String(active));
      });
      layout.classList.toggle('show-fields', panel === 'fields');
      layout.classList.toggle('show-doc', panel === 'original');
      if (panel === 'original') window.scrollTo({ top: $('#detail-layout').offsetTop - 60, behavior: 'smooth' });
    });
  });

  $('#assign-project')?.addEventListener('click', async () => {
    const projectId = $('#f-project').value || null;
    const button = $('#assign-project');
    const restore = setButtonBusy(button, true, '归类中…');
    try {
      await invoices.assignProject([invoiceId], projectId);
      toast('归属已更新');
      await refresh();
    } catch (error) {
      toast(error.message, 'error');
      restore();
    }
  });

  function openReimbursementDialog() {
    openFormDialog({
      title: '登记报销',
      description: '登记后发票进入「已报销（待到账）」，金额可以按实际报销规则调整。',
      submitLabel: '登记报销',
      body: `<div class="form-grid">
        <div class="field"><label for="reimburse-amount">报销金额（元）</label>
          <input class="input" id="reimburse-amount" inputmode="decimal" value="${yuanFromCents(
            detail.totalCents ?? 0,
          )}" /></div>
        <div class="field"><label for="reimburse-date">报销日期</label>
          <input class="input" id="reimburse-date" type="date" value="${todayIso()}" /></div>
      </div>`,
      onSubmit: async ({ dialog }) => {
        await invoices.reimbursement(invoiceId, {
          status: 'reimbursed',
          reimbursedAmountCents: centsFromYuan(
            dialog.querySelector('#reimburse-amount').value,
            '报销金额',
          ),
          reimbursementDate: dialog.querySelector('#reimburse-date').value,
        });
        toast('已登记报销');
        await refresh();
      },
    });
  }

  function openArrivalDialog() {
    openFormDialog({
      title: arrivedCents > 0 ? '更新到账' : '登记到账',
      description: '填写实际到账金额与日期。实际到账可以小于登记报销金额，形成部分到账。',
      submitLabel: arrivedCents > 0 ? '保存到账' : '登记到账',
      body: `<div class="form-grid">
        <div class="field"><label for="arrival-amount">实际到账金额（元）</label>
          <input class="input" id="arrival-amount" inputmode="decimal" value="${yuanFromCents(
            arrivedCents || registeredCents || detail.totalCents || 0,
          )}" /></div>
        <div class="field"><label for="arrival-date">到账日期</label>
          <input class="input" id="arrival-date" type="date" value="${esc(
            detail.arrivalDate ?? todayIso(),
          )}" /></div>
      </div>
      <p class="small muted">本次操作会覆盖这张票的到账记录；批次到账请到批次详情登记，避免重复。</p>`,
      onSubmit: async ({ dialog }) => {
        await invoices.reimbursement(invoiceId, {
          status: 'received',
          reimbursedAmountCents: registeredCents || detail.totalCents || null,
          reimbursementDate: detail.reimbursementDate ?? todayIso(),
          arrivedAmountCents: centsFromYuan(
            dialog.querySelector('#arrival-amount').value,
            '实际到账金额',
          ),
          arrivalDate: dialog.querySelector('#arrival-date').value,
        });
        toast('已登记到账');
        await refresh();
      },
    });
  }

  $('#register-reimbursement')?.addEventListener('click', openReimbursementDialog);
  $('#register-arrival')?.addEventListener('click', openArrivalDialog);

  $('#edit-reimbursement')?.addEventListener('click', () => {
    const fields = [
      {
        name: 'amount',
        label: '报销金额（元）',
        value: yuanFromCents(detail.reimbursedAmountCents ?? detail.totalCents ?? 0),
      },
      {
        name: 'reimbursementDate',
        label: '报销日期',
        value: detail.reimbursementDate ?? todayIso(),
        type: 'date',
      },
    ];
    if (reimbursementStatus === 'received') {
      fields.push(
        {
          name: 'arrivedAmount',
          label: '实际到账金额（元）',
          value: yuanFromCents(detail.arrivedAmountCents ?? detail.reimbursedAmountCents ?? 0),
        },
        {
          name: 'arrivalDate',
          label: '到账日期',
          value: detail.arrivalDate ?? todayIso(),
          type: 'date',
        },
      );
    }
    openFormDialog({
      title: '更正报销与到账信息',
      description: '修改会保留原操作记录并写入新的变更记录。',
      submitLabel: '保存更正',
      body: `<div class="form-grid">${fields
        .map(
          (field) => `<div class="field"><label for="edit-${field.name}">${field.label}</label>
            <input class="input" id="edit-${field.name}" name="${field.name}" ${
              field.type === 'date' ? 'type="date"' : 'inputmode="decimal"'
            } value="${esc(field.value)}" /></div>`,
        )
        .join('')}</div>`,
      onSubmit: async ({ dialog }) => {
        const body = {
          status: reimbursementStatus,
          reimbursedAmountCents: centsFromYuan(
            dialog.querySelector('[name="amount"]').value,
            '报销金额',
          ),
          reimbursementDate: dialog.querySelector('[name="reimbursementDate"]').value,
        };
        if (reimbursementStatus === 'received') {
          body.arrivedAmountCents = centsFromYuan(
            dialog.querySelector('[name="arrivedAmount"]').value,
            '实际到账金额',
          );
          body.arrivalDate = dialog.querySelector('[name="arrivalDate"]').value;
        }
        await invoices.reimbursement(invoiceId, body);
        toast('报销信息已更新');
        await refresh();
      },
    });
  });

  $('#undo-reimbursement')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '撤销报销登记？',
      body: '撤销后会清空这张票的报销金额与日期，状态回到「未报销」。操作会记录在操作记录中。',
      confirmLabel: '撤销报销',
    });
    if (!ok) return;
    try {
      await invoices.reimbursement(invoiceId, { status: 'unreimbursed' });
      toast('已撤销报销状态');
      await refresh();
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#undo-arrival')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '撤销到账记录？',
      body: '撤销后实际到账金额会清空，发票回到「已报销（待到账）」。报销金额与日期保留。',
      confirmLabel: '撤销到账',
    });
    if (!ok) return;
    try {
      await invoices.reimbursement(invoiceId, {
        status: 'reimbursed',
        reimbursedAmountCents: registeredCents,
        reimbursementDate: detail.reimbursementDate,
      });
      toast('已撤销到账');
      await refresh();
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  const moreButton = $('#detail-more');
  const moreMenu = $('#detail-more-menu');
  if (moreButton && moreMenu) {
    moreButton.addEventListener('click', (event) => {
      event.stopPropagation();
      const open = moreMenu.hidden;
      moreMenu.hidden = !open;
      moreButton.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener(
      'click',
      () => {
        moreMenu.hidden = true;
        moreButton.setAttribute('aria-expanded', 'false');
      },
      { once: true },
    );
  }

  $('#delete-invoice')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '删除这张发票？',
      body: `将删除发票记录与原件文件，无法恢复。${
        detail.projectName ? `当前归属项目「${esc(detail.projectName)}」。` : ''
      }`,
      confirmLabel: '删除发票',
    });
    if (!ok) return;
    try {
      await invoices.remove(invoiceId);
      toast('发票已删除');
      location.hash = back.href.replace(/^#/, '');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  window.addEventListener(
    'hashchange',
    () => {
      // 页面离开后无需额外清理
    },
    { once: true },
  );

  void currentProject;
  void itemCount;
}
