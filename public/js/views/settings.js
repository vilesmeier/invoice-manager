import { api } from '../api.js';
import { esc, formatDateTime, toast } from '../util.js';

const STATUS_LABELS = {
  idle: '空闲',
  syncing: '同步中',
  error: '异常',
};

const MESSAGE_STATUS = {
  imported: ['已导入', 'badge-confirmed'],
  partial: ['部分失败', 'badge-needs_review'],
  failed: ['失败', 'badge-failed'],
  skipped: ['已跳过', 'badge-muted'],
};

export async function renderSettings(view, ctx) {
  if (ctx.me.user.role !== 'admin') {
    view.innerHTML = '<div class="banner banner-warn"><div>仅工作空间管理员可以访问设置。</div></div>';
    return;
  }

  const [accountPayload, tokenPayload, messagesPayload] = await Promise.all([
    api('/api/mail/account'),
    api('/api/tokens'),
    api('/api/mail/messages?pageSize=20'),
  ]);
  const account = accountPayload.account;
  const tokens = tokenPayload.items;
  const messages = messagesPayload.items;

  const accountForm = account
    ? `<div class="grid-2">
         <div class="field"><label>IMAP 服务器</label><input class="input" id="mail-host" value="${esc(account.host)}" /></div>
         <div class="field"><label>端口</label><input class="input" id="mail-port" type="number" value="${account.port}" /></div>
       </div>
       <div class="grid-2" style="margin-top:10px">
         <div class="field"><label>用户名</label><input class="input" id="mail-username" value="${esc(account.username)}" /></div>
         <div class="field"><label>密码 / 授权码（留空表示不修改）</label><input class="input" id="mail-password" type="password" placeholder="不修改请留空" /></div>
       </div>
       <div class="grid-3" style="margin-top:10px">
         <div class="field"><label>文件夹</label><input class="input" id="mail-folder" value="${esc(account.folder)}" /></div>
         <div class="field"><label>同步间隔（分钟）</label><input class="input" id="mail-interval" type="number" value="${account.intervalMinutes}" /></div>
         <div class="field"><label>SSL</label>
           <select class="select" id="mail-secure">
             <option value="true" ${account.secure ? 'selected' : ''}>是（993）</option>
             <option value="false" ${!account.secure ? 'selected' : ''}>否（143）</option>
           </select>
         </div>
       </div>`
    : `<div class="grid-2">
         <div class="field"><label>IMAP 服务器</label><input class="input" id="mail-host" placeholder="imap.example.com" /></div>
         <div class="field"><label>端口</label><input class="input" id="mail-port" type="number" value="993" /></div>
       </div>
       <div class="grid-2" style="margin-top:10px">
         <div class="field"><label>用户名</label><input class="input" id="mail-username" /></div>
         <div class="field"><label>密码 / 授权码</label><input class="input" id="mail-password" type="password" /></div>
       </div>
       <div class="grid-3" style="margin-top:10px">
         <div class="field"><label>文件夹</label><input class="input" id="mail-folder" value="INBOX" /></div>
         <div class="field"><label>同步间隔（分钟）</label><input class="input" id="mail-interval" type="number" value="15" /></div>
         <div class="field"><label>SSL</label>
           <select class="select" id="mail-secure"><option value="true" selected>是（993）</option><option value="false">否（143）</option></select>
         </div>
       </div>`;

  view.innerHTML = `
    <div class="page-head">
      <div><h1 class="page-title">设置</h1>
        <p class="page-sub">邮箱自动导入与 MCP 只读凭据 · 仅管理员可见</p></div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <h2>邮箱自动导入</h2>
        <span class="spacer"></span>
        ${account ? `<span class="badge badge-${account.status === 'error' ? 'failed' : account.status === 'syncing' ? 'needs_review' : 'confirmed'}">${esc(STATUS_LABELS[account.status] ?? account.status)}</span>` : '<span class="badge badge-muted">未配置</span>'}
        ${account ? `<span class="badge badge-${account.enabled ? 'confirmed' : 'muted'}">${account.enabled ? '已启用' : '已暂停'}</span>` : ''}
      </div>
      <div class="panel-body">
        ${account ? `<p class="small muted">最近同步：${esc(formatDateTime(account.lastSyncAt))} ·
          下次：${esc(formatDateTime(account.nextSyncAt))} ·
          进度：UIDVALIDITY ${esc(accountPayload.syncState?.uidValidity ?? '—')} / UID ${esc(String(accountPayload.syncState?.lastUid ?? '—'))}
          ${account.lastError ? ` · <span style="color:var(--accent)">${esc(account.lastError)}</span>` : ''}</p>` : ''}
        ${accountForm}
        <div class="grid-2" style="margin-top:10px">
          <div class="field"><label>首次同步起点</label>
            <select class="select" id="mail-start-mode" ${account ? 'disabled' : ''}>
              <option value="now" ${account?.startMode === 'now' ? 'selected' : ''}>从现在开始（默认）</option>
              <option value="days" ${account?.startMode === 'days' ? 'selected' : ''}>回看最近若干天</option>
              <option value="all" ${account?.startMode === 'all' ? 'selected' : ''}>全部历史</option>
            </select>
          </div>
          <div class="field"><label>回看天数（起点为「回看」时）</label><input class="input" id="mail-start-days" type="number" value="${account?.startDays ?? 7}" ${account ? 'disabled' : ''} /></div>
        </div>
        <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
          <button class="btn" id="mail-test">测试连接</button>
          <button class="btn btn-primary" id="mail-save">保存配置</button>
          <button class="btn" id="mail-sync" ${account ? '' : 'disabled'}>立即同步</button>
          <button class="btn" id="mail-toggle" ${account ? '' : 'disabled'}>${account?.enabled ? '暂停同步' : '启用同步'}</button>
        </div>
        <p class="small muted" style="margin-top:10px">只读同步：不会改变邮件已读状态；只保存定位与审计所需的元数据。</p>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head"><h2>导入记录</h2><span class="spacer"></span><span class="small muted">共 ${messagesPayload.total} 封</span></div>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>邮件</th><th>发件人</th><th>时间</th><th>状态</th><th>附件</th></tr></thead>
          <tbody>
            ${messages.length ? messages.map((message) => {
              const [label, cls] = MESSAGE_STATUS[message.status] ?? [message.status, 'badge-muted'];
              return `<tr>
                <td><div class="row-title">${esc(message.subject ?? '（无主题）')}</div>
                    <div class="row-sub">UID ${message.uid} · ${esc(message.folder)}</div></td>
                <td>${esc(message.from ?? '—')}</td>
                <td>${esc(formatDateTime(message.sentAt ?? message.createdAt))}</td>
                <td><span class="badge ${cls}">${label}</span>
                    <div class="row-sub">导入 ${message.importedCount} · 跳过 ${message.skippedCount} · 失败 ${message.failedCount}</div></td>
                <td>
                  ${message.attachments.length
                    ? message.attachments.map((attachment) => `
                        <div class="row-sub" style="margin-bottom:4px">
                          ${esc(attachment.filename ?? 'attachment.pdf')} · ${esc(attachment.status)}
                          ${attachment.error ? ` · <span style="color:var(--accent)">${esc(attachment.error)}</span>` : ''}
                          ${attachment.status === 'failed' ? ` <button class="btn btn-sm retry-attachment" data-id="${esc(attachment.id)}">重试</button>` : ''}
                          ${attachment.invoiceId ? ` <a class="btn btn-sm" href="#/invoices/${esc(attachment.invoiceId)}">查看发票</a>` : ''}
                        </div>`).join('')
                    : '<span class="muted">无 PDF 附件</span>'}
                </td>
              </tr>`;
            }).join('') : '<tr><td colspan="5"><div class="empty"><h3>暂无导入记录</h3><p>保存邮箱并点击「立即同步」</p></div></td></tr>'}
          </tbody>
        </table>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head"><h2>MCP 只读凭据</h2><span class="spacer"></span>
        <button class="btn btn-sm btn-primary" id="token-create">创建凭据</button></div>
      <div class="panel-body">
        <div id="token-result"></div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>名称</th><th>前缀</th><th>创建</th><th>过期</th><th>最近使用</th><th></th></tr></thead>
            <tbody>
              ${tokens.length ? tokens.map((token) => `<tr>
                <td class="row-title">${esc(token.name)}</td>
                <td class="mono">${esc(token.prefix)}…</td>
                <td>${esc(formatDateTime(token.createdAt))}</td>
                <td>${token.revokedAt ? '<span class="badge badge-failed">已撤销</span>' : esc(formatDateTime(token.expiresAt))}</td>
                <td>${esc(formatDateTime(token.lastUsedAt))}</td>
                <td class="actions">${token.revokedAt ? '' : `<button class="btn btn-sm btn-danger revoke-token" data-id="${esc(token.id)}">撤销</button>`}</td>
              </tr>`).join('') : '<tr><td colspan="6"><div class="empty">还没有 MCP 凭据</div></td></tr>'}
            </tbody>
          </table>
        </div>
        <p class="small muted" style="margin-top:12px">凭据只读、绑定当前工作空间，可用于 mcp-server/ 的 stdio 桥接。明文只显示一次。</p>
      </div>
    </div>
  `;

  const $ = (selector) => view.querySelector(selector);

  function readForm() {
    return {
      host: $('#mail-host').value.trim(),
      port: Number($('#mail-port').value),
      secure: $('#mail-secure').value === 'true',
      username: $('#mail-username').value.trim(),
      password: $('#mail-password').value || undefined,
      folder: $('#mail-folder').value.trim() || 'INBOX',
      intervalMinutes: Number($('#mail-interval').value),
      startMode: $('#mail-start-mode').value,
      startDays: Number($('#mail-start-days').value),
    };
  }

  $('#mail-test').addEventListener('click', async () => {
    try {
      const result = await api('/api/mail/test', { method: 'POST', body: readForm() });
      toast(`连接成功：${result.folder}，${result.exists} 封邮件`);
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#mail-save').addEventListener('click', async () => {
    try {
      const body = readForm();
      if (!body.password) delete body.password;
      await api('/api/mail/account', { method: 'POST', body });
      toast('邮箱配置已保存');
      await renderSettings(view, ctx);
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#mail-sync').addEventListener('click', async () => {
    try {
      await api('/api/mail/sync', { method: 'POST' });
      toast('已开始同步');
      setTimeout(() => void renderSettings(view, ctx), 1500);
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#mail-toggle').addEventListener('click', async () => {
    try {
      await api('/api/mail/account', { method: 'PATCH', body: { enabled: !account?.enabled } });
      toast(account?.enabled ? '已暂停' : '已启用');
      await renderSettings(view, ctx);
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  view.querySelectorAll('.retry-attachment').forEach((button) => {
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const result = await api(`/api/mail/attachments/${button.dataset.id}/retry`, { method: 'POST' });
        toast(result.status === 'imported' ? '重试成功' : `重试结果：${result.status}`);
        await renderSettings(view, ctx);
      } catch (error) {
        toast(error.message, 'error');
        button.disabled = false;
      }
    });
  });

  $('#token-create').addEventListener('click', async () => {
    const name = prompt('凭据名称（用于区分调用方）', 'MCP 客户端');
    if (name === null) return;
    try {
      const created = await api('/api/tokens', { method: 'POST', body: { name, expiresInDays: 90 } });
      $('#token-result').innerHTML = `
        <div class="banner banner-info" style="margin-bottom:12px"><div>
          <strong>凭据已创建，仅显示一次</strong>
          <code style="word-break:break-all">${esc(created.token)}</code><br/>
          过期时间：${esc(formatDateTime(created.expiresAt))}
        </div></div>`;
      toast('凭据已创建');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  view.querySelectorAll('.revoke-token').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!confirm('撤销后该凭据立即失效，确定？')) return;
      try {
        await api(`/api/tokens/${button.dataset.id}`, { method: 'DELETE' });
        toast('已撤销');
        await renderSettings(view, ctx);
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  });
}
