import { api } from '../api.js';
import { copyText, esc, formatDateTime, toast } from '../util.js';
import {
  confirmDialog,
  emptyState,
  errorState,
  icon,
  openFormDialog,
  pageHeader,
  setButtonBusy,
  statusBadge,
} from '../ui.js';

const MAIL_STATUS_LABELS = { idle: '空闲', syncing: '同步中', error: '异常' };
const MESSAGE_STATUS = {
  imported: ['已导入', 'success'],
  partial: ['部分失败', 'warn'],
  failed: ['失败', 'danger'],
  skipped: ['已跳过', 'neutral'],
};

export async function renderSettings(view, ctx) {
  if (ctx.me.user.role !== 'admin') {
    view.innerHTML = `<div class="standalone-state">
      <div class="empty-icon">${icon('lock', 24)}</div>
      <h1>没有访问权限</h1>
      <p>设置仅工作空间管理员可以访问。</p>
      <div class="state-actions"><a class="btn btn-primary" href="#/inbox">${icon('ledger', 15)}返回台账</a></div>
    </div>`;
    return;
  }

  const state = {
    account: null,
    syncState: null,
    tokens: [],
    messages: [],
    totalMessages: 0,
    messagePageSize: 20,
    errors: {},
    createdToken: null,
    testResult: '',
    activeSection: 'mail',
    loading: true,
  };

  async function loadAll({ quiet = false } = {}) {
    if (!quiet) paintLoading();
    const [accountRes, tokensRes, messagesRes] = await Promise.allSettled([
      api('/api/mail/account'),
      api('/api/tokens'),
      api(`/api/mail/messages?pageSize=${state.messagePageSize}`),
    ]);
    state.errors = {};
    if (accountRes.status === 'fulfilled') {
      state.account = accountRes.value.account;
      state.syncState = accountRes.value.syncState;
    } else {
      state.errors.account = accountRes.reason;
    }
    if (tokensRes.status === 'fulfilled') {
      state.tokens = tokensRes.value.items;
    } else {
      state.errors.tokens = tokensRes.reason;
    }
    if (messagesRes.status === 'fulfilled') {
      state.messages = messagesRes.value.items;
      state.totalMessages = messagesRes.value.total;
    } else {
      state.errors.messages = messagesRes.reason;
    }
    state.loading = false;
    paint();
  }

  function paintLoading() {
    view.innerHTML = `<div class="page"><div class="page-loading"><span class="spinner"></span>正在读取设置…</div></div>`;
  }

  function accountForm() {
    const account = state.account;
    const disabled = Boolean(account);
    return `<div class="settings-form">
      <div class="form-section-title">${icon('mail', 12)}连接设置</div>
      <div class="form-grid">
        <div class="field"><label for="mail-host">IMAP 服务器</label>
          <input class="input" id="mail-host" value="${esc(account?.host ?? '')}" placeholder="imap.example.com" /></div>
        <div class="field"><label for="mail-port">端口</label>
          <input class="input" id="mail-port" inputmode="numeric" value="${esc(account?.port ?? 993)}" /></div>
        <div class="field"><label for="mail-username">用户名</label>
          <input class="input" id="mail-username" value="${esc(account?.username ?? '')}" autocomplete="username" /></div>
        <div class="field"><label for="mail-password">密码 / 授权码${account ? '（留空不修改）' : ''}</label>
          <input class="input" id="mail-password" type="password" autocomplete="new-password" placeholder="${
            account ? '不修改请留空' : '应用专用密码'
          }" /></div>
        <div class="field"><label for="mail-folder">文件夹</label>
          <input class="input" id="mail-folder" value="${esc(account?.folder ?? 'INBOX')}" /></div>
        <div class="field"><label for="mail-secure">SSL</label>
          <select class="select" id="mail-secure">
            <option value="true" ${account?.secure !== false ? 'selected' : ''}>是（通常 993）</option>
            <option value="false" ${account?.secure === false ? 'selected' : ''}>否（通常 143）</option>
          </select></div>
      </div>
      <div class="form-section-title">${icon('clock', 12)}同步计划</div>
      <div class="form-grid">
        <div class="field"><label for="mail-interval">同步间隔（分钟）</label>
          <input class="input" id="mail-interval" inputmode="numeric" value="${esc(account?.intervalMinutes ?? 15)}" /></div>
        <div class="field"><label for="mail-start-mode">首次同步起点</label>
          <select class="select" id="mail-start-mode" ${disabled ? 'disabled' : ''}>
            <option value="now" ${account?.startMode !== 'days' && account?.startMode !== 'all' ? 'selected' : ''}>从现在开始</option>
            <option value="days" ${account?.startMode === 'days' ? 'selected' : ''}>回看最近若干天</option>
            <option value="all" ${account?.startMode === 'all' ? 'selected' : ''}>全部历史</option>
          </select></div>
        <div class="field"><label for="mail-start-days">回看天数</label>
          <input class="input" id="mail-start-days" inputmode="numeric" value="${esc(account?.startDays ?? 7)}" ${
            disabled ? 'disabled' : ''
          } /></div>
      </div>
      <p class="field-hint">${disabled ? '起点设置只在首次配置时生效；重新连接请新建邮箱配置。' : '首次同步前选择回看范围，可避免一次性导入全部历史邮件。'}</p>
      ${
        state.testResult
          ? `<div class="notice notice-success">${icon('check-circle', 15)}<div>${esc(state.testResult)}</div></div>`
          : ''
      }
      <div class="settings-actions">
        <button class="btn" type="button" id="mail-test">${icon('link', 14)}测试连接</button>
        <button class="btn btn-primary" type="button" id="mail-save">${icon('check', 14)}保存配置</button>
        <button class="btn" type="button" id="mail-sync" ${disabled ? 'disabled' : ''}>${icon('refresh', 14)}立即同步</button>
        <button class="btn" type="button" id="mail-toggle" ${disabled ? 'disabled' : ''}>${icon(
          account?.enabled ? 'lock' : 'check',
          14,
        )}${account?.enabled ? '暂停同步' : '启用同步'}</button>
        <span class="spacer"></span>
        <span class="small muted">只读同步 · 不改变邮件已读状态</span>
      </div>
    </div>`;
  }

  function accountStatus() {
    const account = state.account;
    if (!account) return '<span class="status status-neutral"><span class="status-dot"></span>未配置</span>';
    return `${statusBadge(
      account.status === 'error' ? 'failed' : account.status === 'syncing' ? 'needs_review' : 'active',
      MAIL_STATUS_LABELS[account.status] ?? account.status,
      { tone: account.status === 'error' ? 'danger' : account.status === 'syncing' ? 'warn' : 'success' },
    )}
      ${statusBadge(account.enabled ? 'active' : 'reversed', account.enabled ? '已启用' : '已暂停', {
        tone: account.enabled ? 'success' : 'neutral',
      })}`;
  }

  function mailSection() {
    const account = state.account;
    if (state.errors.account) {
      return `<section class="settings-section" id="settings-mail" data-section="mail">
        <div class="settings-section-head"><h2>邮箱导入</h2><p>读取邮箱中的 PDF 附件并导入收件箱。</p></div>
        ${errorState({
          title: '邮箱配置读取失败',
          body: state.errors.account.message,
          retry: 'data-settings-retry',
        })}
      </section>`;
    }
    return `<section class="settings-section" id="settings-mail" data-section="mail">
      <div class="settings-section-head">
        <h2>邮箱导入</h2>
        <p>通过 IMAP 只读同步邮箱，将 PDF 附件导入台账；附件判重与上传共用同一套 SHA-256 规则。</p>
      </div>
      <div class="panel">
        <div class="panel-head">
          <h2>连接状态</h2>
          <span class="spacer"></span>
          ${accountStatus()}
        </div>
        <div class="panel-body">
          ${
            account
              ? `<div class="settings-status-line">
                  ${icon('clock', 13)}最近同步 ${esc(formatDateTime(account.lastSyncAt))}
                  · 下次 ${esc(formatDateTime(account.nextSyncAt))}
                  · ${esc(account.folder)} / UIDVALIDITY ${esc(state.syncState?.uidValidity ?? '—')} / UID ${esc(
                    String(state.syncState?.lastUid ?? '—'),
                  )}
                </div>`
              : `<div class="settings-status-line">${icon('info', 13)}尚未配置邮箱。填写下方连接信息后保存，再决定首次同步起点。</div>`
          }
          ${account?.lastError ? `<div class="notice notice-danger" style="margin-top:10px">${icon('alert', 15)}<div><strong>最近一次同步失败</strong>${esc(account.lastError)}</div></div>` : ''}
          <div style="margin-top:14px">${accountForm()}</div>
        </div>
      </div>
    </section>`;
  }

  function historySection() {
    if (state.errors.messages) {
      return `<section class="settings-section" id="settings-history" data-section="history">
        <div class="settings-section-head"><h2>同步历史</h2><p>每次同步的邮件、附件与导入结果。</p></div>
        ${errorState({
          title: '同步历史读取失败',
          body: state.errors.messages.message,
          retry: 'data-settings-retry',
        })}
      </section>`;
    }
    return `<section class="settings-section" id="settings-history" data-section="history">
      <div class="settings-section-head">
        <h2>同步历史</h2>
        <p>按同步顺序记录邮件处理结果。失败附件可以单独重试，不影响同一封邮件的其他附件。</p>
      </div>
      <div class="panel">
        <div class="panel-head">
          <h2>最近邮件</h2>
          <span class="spacer"></span>
          <span class="small muted">共 ${state.totalMessages} 封 · 显示 ${state.messages.length} 封</span>
          <button class="btn btn-sm btn-ghost" type="button" id="refresh-history">${icon('refresh', 13)}刷新</button>
        </div>
        <div class="panel-body" style="padding:0">
          ${
            state.messages.length
              ? `<div class="settings-history-list">${state.messages
                  .map((message) => {
                    const [label, tone] = MESSAGE_STATUS[message.status] ?? [message.status, 'neutral'];
                    return `<article class="settings-history-card">
                      <div class="history-head">
                        <div class="history-title">
                          <strong>${esc(message.subject ?? '（无主题）')}</strong>
                          <span>${esc(message.from ?? '未知发件人')} · ${esc(message.folder)} / UID ${esc(
                            String(message.uid),
                          )}</span>
                        </div>
                        ${statusBadge(message.status, label, { tone })}
                      </div>
                      <div class="history-meta">
                        <span>${esc(formatDateTime(message.sentAt ?? message.createdAt))}</span>
                        <span>导入 ${message.importedCount}</span>
                        <span>跳过 ${message.skippedCount}</span>
                        <span>失败 ${message.failedCount}</span>
                      </div>
                      ${
                        message.attachments.length
                          ? `<div class="attachment-list">${message.attachments
                              .map(
                                (attachment) => `<div class="attachment-row">
                                  ${icon('paperclip', 12)}
                                  <span class="name" title="${esc(attachment.filename ?? '')}">${esc(
                                    attachment.filename ?? 'attachment.pdf',
                                  )}</span>
                                  <span>${esc(attachment.status)}</span>
                                  ${attachment.error ? `<span class="tone-danger">${esc(attachment.error)}</span>` : ''}
                                  <span class="actions">
                                    ${
                                      attachment.invoiceId
                                        ? `<a class="btn btn-sm btn-ghost" href="#/invoices/${esc(
                                            attachment.invoiceId,
                                          )}">查看发票</a>`
                                        : ''
                                    }
                                    ${
                                      attachment.status === 'failed'
                                        ? `<button class="btn btn-sm btn-ghost retry-attachment" type="button" data-id="${esc(
                                            attachment.id,
                                          )}">重试</button>`
                                        : ''
                                    }
                                  </span>
                                </div>`,
                              )
                              .join('')}</div>`
                          : '<div class="history-meta" style="margin-top:6px"><span>无 PDF 附件</span></div>'
                      }
                    </article>`;
                  })
                  .join('')}</div>`
              : emptyState({
                  iconName: 'mail',
                  title: '还没有同步记录',
                  body: state.account ? '保存邮箱后点击「立即同步」，这里会显示每封邮件的处理结果。' : '先配置邮箱再同步。',
                  compact: true,
                })
          }
          ${
            state.messages.length < state.totalMessages
              ? `<div class="panel-foot"><span class="small muted">已显示 ${state.messages.length} / ${state.totalMessages} 封</span>
                  <span class="spacer"></span><button class="btn btn-sm" type="button" id="more-history">${icon(
                    'chevron-down',
                    13,
                  )}加载更多</button></div>`
              : ''
          }
        </div>
      </div>
    </section>`;
  }

  function tokenSection() {
    return `<section class="settings-section" id="settings-tokens" data-section="tokens">
      <div class="settings-section-head">
        <h2>MCP 凭据</h2>
        <p>只读凭据绑定当前工作空间，供 mcp-server/ 的 stdio 桥接使用。明文只在创建时显示一次。</p>
      </div>
      <div class="panel">
        <div class="panel-head">
          <h2>访问凭据</h2>
          <span class="spacer"></span>
          <span class="small muted">${state.tokens.filter((token) => !token.revokedAt).length} 个有效</span>
          <button class="btn btn-sm btn-primary" type="button" id="create-token">${icon('plus', 13)}创建凭据</button>
        </div>
        <div class="panel-body">
          ${
            state.createdToken
              ? `<div class="notice notice-info" style="margin-bottom:12px">${icon('key', 16)}<div style="min-width:0">
                  <strong>凭据已创建，仅显示一次</strong>
                  <div class="token-secret"><span>${esc(state.createdToken.token)}</span>
                    <button type="button" id="copy-token">复制</button></div>
                  <p class="small" style="margin:5px 0 0">有效期至 ${esc(
                    formatDateTime(state.createdToken.expiresAt),
                  )}。关闭后无法再次查看明文。</p>
                </div></div>`
              : ''
          }
          ${
            state.errors.tokens
              ? errorState({
                  title: '凭据读取失败',
                  body: state.errors.tokens.message,
                  retry: 'data-settings-retry',
                })
              : state.tokens.length
                ? `<div class="token-list">${state.tokens
                    .map(
                      (token) => `<article class="token-row">
                        <div class="token-main">
                          <strong>${esc(token.name)}</strong>
                          <span class="mono">${esc(token.prefix)}…</span>
                        </div>
                        <div class="token-meta">
                          <span>创建 ${esc(formatDateTime(token.createdAt))}</span>
                          <span>最近使用 ${esc(formatDateTime(token.lastUsedAt))}</span>
                          <span>${token.revokedAt ? '已撤销' : `过期 ${esc(formatDateTime(token.expiresAt))}`}</span>
                        </div>
                        <div class="token-actions">
                          ${statusBadge(token.revokedAt ? 'reversed' : 'active', token.revokedAt ? '已撤销' : '有效', {
                            tone: token.revokedAt ? 'neutral' : 'success',
                          })}
                          ${
                            token.revokedAt
                              ? ''
                              : `<button class="btn btn-sm btn-danger revoke-token" type="button" data-id="${esc(
                                  token.id,
                                )}" data-name="${esc(token.name)}">撤销</button>`
                          }
                        </div>
                      </article>`,
                    )
                    .join('')}</div>`
                : emptyState({
                    iconName: 'key',
                    title: '还没有 MCP 凭据',
                    body: '创建只读凭据后，可以把它配置到 MCP 客户端；凭据不能访问其他工作空间。',
                    action: `<button class="btn btn-sm btn-primary" type="button" data-create-token>${icon(
                      'plus',
                      13,
                    )}创建凭据</button>`,
                    compact: true,
                  })
          }
          <p class="settings-danger-note" style="margin-top:12px">凭据仅只读、绑定当前工作空间；撤销后立即失效。不要在共享终端或截图里保留明文。</p>
        </div>
      </div>
    </section>`;
  }

  function paint() {
    state.loading = false;
    view.innerHTML = `<div class="page settings-page">
      ${pageHeader({
        eyebrow: '管理 · 设置',
        title: '设置',
        description: `工作空间 ${esc(ctx.me.workspace.name)} 的导入与自动化访问。设置仅管理员可见；成员不显示入口，服务端同样拒绝越权。`,
      })}
      <div class="settings-layout">
        <nav class="settings-index" aria-label="设置分区">
          <button class="settings-nav ${state.activeSection === 'mail' ? 'is-active' : ''}" type="button" data-target="settings-mail">${icon(
            'mail',
            15,
          )}邮箱导入</button>
          <button class="settings-nav ${state.activeSection === 'history' ? 'is-active' : ''}" type="button" data-target="settings-history">${icon(
            'clock',
            15,
          )}同步历史</button>
          <button class="settings-nav ${state.activeSection === 'tokens' ? 'is-active' : ''}" type="button" data-target="settings-tokens">${icon(
            'key',
            15,
          )}MCP 凭据</button>
        </nav>
        <div class="settings-content" id="settings-content">
          ${mailSection()}
          ${historySection()}
          ${tokenSection()}
        </div>
      </div>
    </div>`;

    bindEvents();
  }

  function readMailForm() {
    return {
      host: document.getElementById('mail-host').value.trim(),
      port: Number(document.getElementById('mail-port').value),
      secure: document.getElementById('mail-secure').value === 'true',
      username: document.getElementById('mail-username').value.trim(),
      password: document.getElementById('mail-password').value || undefined,
      folder: document.getElementById('mail-folder').value.trim() || 'INBOX',
      intervalMinutes: Number(document.getElementById('mail-interval').value),
      startMode: document.getElementById('mail-start-mode').value,
      startDays: Number(document.getElementById('mail-start-days').value),
    };
  }

  function bindEvents() {
    view.querySelectorAll('[data-settings-retry]').forEach((button) =>
      button.addEventListener('click', () => void loadAll()),
    );

    view.querySelectorAll('.settings-nav').forEach((button) => {
      button.addEventListener('click', () => {
        state.activeSection = button.dataset.target.replace('settings-', '');
        view.querySelectorAll('.settings-nav').forEach((item) => item.classList.toggle('is-active', item === button));
        document.getElementById(button.dataset.target)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    document.getElementById('mail-test')?.addEventListener('click', async () => {
      const button = document.getElementById('mail-test');
      const restore = setButtonBusy(button, true, '测试中…');
      state.testResult = '';
      try {
        const result = await api('/api/mail/test', { method: 'POST', body: readMailForm() });
        state.testResult = `连接成功：${result.folder}，${result.exists} 封邮件。`;
        toast('连接成功');
        paint();
      } catch (error) {
        toast(error.message, 'error');
        restore();
      }
    });

    document.getElementById('mail-save')?.addEventListener('click', async () => {
      const button = document.getElementById('mail-save');
      const restore = setButtonBusy(button, true, '保存中…');
      try {
        const body = readMailForm();
        if (!body.password) delete body.password;
        await api('/api/mail/account', { method: 'POST', body });
        toast('邮箱配置已保存');
        await loadAll({ quiet: true });
      } catch (error) {
        toast(error.message, 'error');
        restore();
      }
    });

    document.getElementById('mail-sync')?.addEventListener('click', async () => {
      const button = document.getElementById('mail-sync');
      const restore = setButtonBusy(button, true, '已提交…');
      try {
        await api('/api/mail/sync', { method: 'POST' });
        toast('已开始同步');
        setTimeout(() => void loadAll({ quiet: true }), 1600);
      } catch (error) {
        toast(error.message, 'error');
        restore();
      }
    });

    document.getElementById('mail-toggle')?.addEventListener('click', async () => {
      const button = document.getElementById('mail-toggle');
      const restore = setButtonBusy(button, true, '保存中…');
      try {
        await api('/api/mail/account', {
          method: 'PATCH',
          body: { enabled: !state.account?.enabled },
        });
        toast(state.account?.enabled ? '已暂停自动同步' : '已启用自动同步');
        await loadAll({ quiet: true });
      } catch (error) {
        toast(error.message, 'error');
        restore();
      }
    });

    document.getElementById('refresh-history')?.addEventListener('click', () => void loadAll({ quiet: true }));
    document.getElementById('more-history')?.addEventListener('click', async () => {
      state.messagePageSize = Math.min(state.messagePageSize + 20, 100);
      await loadAll({ quiet: true });
    });

    view.querySelectorAll('.retry-attachment').forEach((button) => {
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          const result = await api(`/api/mail/attachments/${button.dataset.id}/retry`, {
            method: 'POST',
          });
          toast(result.status === 'imported' ? '重试成功' : `重试结果：${result.status}`);
          await loadAll({ quiet: true });
        } catch (error) {
          toast(error.message, 'error');
          button.disabled = false;
        }
      });
    });

    const createToken = () =>
      openFormDialog({
        title: '创建 MCP 只读凭据',
        description: '明文只在创建后显示一次。凭据绑定当前工作空间，只能读取数据。',
        submitLabel: '创建凭据',
        body: `<div class="field"><label for="token-name">凭据名称</label>
            <input class="input" id="token-name" maxlength="80" placeholder="例如：财务 MCP 客户端" /></div>
          <div class="field"><label for="token-expiry">有效期</label>
            <select class="select" id="token-expiry">
              <option value="30">30 天</option><option value="90" selected>90 天</option>
              <option value="180">180 天</option><option value="365">365 天</option>
            </select></div>`,
        onSubmit: async ({ dialog }) => {
          const created = await api('/api/tokens', {
            method: 'POST',
            body: {
              name: dialog.querySelector('#token-name').value.trim() || 'MCP 客户端',
              expiresInDays: Number(dialog.querySelector('#token-expiry').value),
            },
          });
          state.createdToken = created;
          toast('凭据已创建');
          await loadAll({ quiet: true });
        },
      });

    document.getElementById('create-token')?.addEventListener('click', createToken);
    view.querySelectorAll('[data-create-token]').forEach((button) =>
      button.addEventListener('click', createToken),
    );

    document.getElementById('copy-token')?.addEventListener('click', async () => {
      try {
        await copyText(state.createdToken.token);
        toast('凭据已复制');
      } catch (error) {
        toast(error.message, 'error');
      }
    });

    view.querySelectorAll('.revoke-token').forEach((button) => {
      button.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: `撤销凭据「${esc(button.dataset.name)}」？`,
          body: '撤销后该凭据立即失效；已经发出的 MCP 请求不会再获得数据。',
          confirmLabel: '撤销凭据',
        });
        if (!ok) return;
        try {
          await api(`/api/tokens/${button.dataset.id}`, { method: 'DELETE' });
          if (state.createdToken?.id === button.dataset.id) state.createdToken = null;
          toast('凭据已撤销');
          await loadAll({ quiet: true });
        } catch (error) {
          toast(error.message, 'error');
        }
      });
    });
  }

  void state.loading;
  await loadAll();
}
