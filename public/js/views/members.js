import { members } from '../api.js';
import { esc, formatDateTime, initials, toast } from '../util.js';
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

export async function renderMembers(view, ctx) {
  if (ctx.me.user.role !== 'admin') {
    view.innerHTML = `<div class="standalone-state">
      <div class="empty-icon">${icon('lock', 24)}</div>
      <h1>没有访问权限</h1>
      <p>成员管理仅工作空间管理员可以访问。</p>
      <div class="state-actions"><a class="btn btn-primary" href="#/inbox">${icon('ledger', 15)}返回台账</a></div>
    </div>`;
    return;
  }

  let items = [];
  let search = '';

  async function load() {
    view.innerHTML = `<div class="page"><div class="page-loading"><span class="spinner"></span>正在读取成员…</div></div>`;
    try {
      const payload = await members.list();
      items = payload.items;
    } catch (error) {
      view.innerHTML = `<div class="page">${errorState({
        title: '成员列表没有加载成功',
        body: error.message,
        retry: 'data-members-retry',
      })}</div>`;
      view.querySelector('[data-members-retry]')?.addEventListener('click', () => void load());
      return;
    }
    paint();
  }

  function filtered() {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (member) =>
        member.displayName.toLowerCase().includes(q) || member.email.toLowerCase().includes(q),
    );
  }

  function roleSelect(member) {
    return `<label class="sr-only" for="role-${esc(member.id)}">角色</label>
      <select class="select role-select role-select-input" id="role-${esc(member.id)}"
        data-id="${esc(member.id)}" data-name="${esc(member.displayName)}"
        ${member.id === ctx.me.user.id ? 'disabled' : ''}>
        <option value="admin" ${member.role === 'admin' ? 'selected' : ''}>管理员</option>
        <option value="member" ${member.role === 'member' ? 'selected' : ''}>成员</option>
      </select>`;
  }

  function memberActions(member) {
    const isSelf = member.id === ctx.me.user.id;
    return `<div class="member-actions">
      <button class="btn btn-sm btn-ghost reset" type="button" data-id="${esc(member.id)}"
        data-name="${esc(member.displayName)}">${icon('key', 12)}重置密码</button>
      ${
        isSelf
          ? '<span class="status status-neutral"><span class="status-dot"></span>当前账号</span>'
          : `<button class="btn btn-sm btn-ghost toggle" type="button" data-id="${esc(member.id)}"
               data-active="${member.isActive}" data-name="${esc(member.displayName)}">
               ${icon(member.isActive ? 'lock' : 'check', 12)}${member.isActive ? '停用' : '启用'}
             </button>
             <button class="btn btn-sm btn-danger remove" type="button" data-id="${esc(member.id)}"
               data-name="${esc(member.displayName)}">${icon('trash', 12)}移除</button>`
      }
    </div>`;
  }

  function paint() {
    const activeId = document.activeElement?.id;
    const selectionStart = document.activeElement?.selectionStart ?? null;
    const visible = filtered();
    const admins = items.filter((member) => member.role === 'admin').length;
    const active = items.filter((member) => member.isActive).length;
    const suspended = items.length - active;
    view.innerHTML = `<div class="page members-page">
      ${pageHeader({
        eyebrow: '管理 · 成员',
        title: '成员',
        description: `当前工作空间 ${esc(ctx.me.workspace.name)}。管理员可以新增成员、调整角色、重置密码和移除访问权限；成员的数据范围由服务端工作空间判定。`,
        actions: `<button class="btn btn-primary" type="button" id="new-member">${icon('plus', 15)}新增成员</button>`,
      })}

      <div class="stat-grid">
        ${statCard({ label: '成员总数', value: `${items.length} 名`, foot: `工作空间 ${ctx.me.workspace.name}` })}
        ${statCard({ label: '管理员', value: `${admins} 名`, foot: '至少保留一名管理员' })}
        ${statCard({ label: '可登录', value: `${active} 名`, foot: suspended ? `${suspended} 名已停用` : '没有停用账号' })}
      </div>

      <div class="panel" style="margin-top:14px">
        <div class="list-toolbar">
          <div class="list-title"><strong>成员与角色</strong><span>${items.length} 名</span></div>
          <div class="search-box" style="max-width:280px">
            ${icon('search', 15, 'search-icon')}
            <label class="sr-only" for="member-search">搜索成员</label>
            <input class="input" id="member-search" type="search" placeholder="搜索姓名或邮箱" autocomplete="off" value="${esc(search)}" />
          </div>
        </div>
        <div class="table-wrap member-table">
          <table class="table">
            <caption class="sr-only">工作空间成员与角色</caption>
            <thead><tr><th>成员</th><th>角色</th><th>状态</th><th>加入时间</th><th class="actions">操作</th></tr></thead>
            <tbody>
              ${
                visible.length
                  ? visible
                      .map(
                        (member) => `<tr>
                          <td><div class="member-cell">
                            <span class="avatar">${esc(initials(member.displayName))}</span>
                            <span class="member-name"><strong>${esc(member.displayName)}${
                              member.id === ctx.me.user.id ? ' · 我' : ''
                            }</strong><span>${esc(member.email)}</span></span>
                          </div></td>
                          <td>${roleSelect(member)}</td>
                          <td>${statusBadge(member.isActive ? 'active' : 'reversed', member.isActive ? '启用' : '停用', {
                            tone: member.isActive ? 'success' : 'neutral',
                          })}</td>
                          <td class="nowrap">${esc(formatDateTime(member.createdAt))}</td>
                          <td class="actions">${memberActions(member)}</td>
                        </tr>`,
                      )
                      .join('')
                  : `<tr><td colspan="5">${emptyState({
                      iconName: 'users',
                      title: '没有匹配的成员',
                      body: '换一个关键词，或新增一名成员。',
                      compact: true,
                    })}</td></tr>`
              }
            </tbody>
          </table>
        </div>

        <div class="member-cards">
          ${
            visible.length
              ? visible
                  .map(
                    (member) => `<article class="member-card">
                      <div class="member-card-top">
                        <span class="avatar">${esc(initials(member.displayName))}</span>
                        <span class="member-name"><strong>${esc(member.displayName)}${
                          member.id === ctx.me.user.id ? ' · 我' : ''
                        }</strong><span>${esc(member.email)}</span></span>
                        ${roleSelect(member)}
                      </div>
                      <div class="member-card-meta">
                        ${statusBadge(member.isActive ? 'active' : 'reversed', member.isActive ? '启用' : '停用', {
                          tone: member.isActive ? 'success' : 'neutral',
                        })}
                        <span>加入 ${esc(formatDateTime(member.createdAt))}</span>
                      </div>
                      ${memberActions(member)}
                    </article>`,
                  )
                  .join('')
              : emptyState({ iconName: 'users', title: '没有匹配的成员', body: '换一个关键词试试。', compact: true })
          }
        </div>
        <div class="panel-foot">
          <span class="small muted">密码使用 scrypt 散列存储；停用或移除后会话立即失效。</span>
        </div>
      </div>
    </div>`;

    const searchInput = document.getElementById('member-search');
    searchInput.addEventListener('input', () => {
      search = searchInput.value;
      paint();
    });

    document.getElementById('new-member')?.addEventListener('click', openNewMember);
    view.querySelectorAll('.role-select-input').forEach((select) => {
      let previous = select.value;
      select.addEventListener('change', async () => {
        select.disabled = true;
        try {
          await members.update(select.dataset.id, { role: select.value });
          toast('角色已更新');
          await load();
        } catch (error) {
          toast(error.message, 'error');
          select.value = previous;
          select.disabled = false;
        }
      });
    });
    view.querySelectorAll('.reset').forEach((button) =>
      button.addEventListener('click', () => openPasswordDialog(button.dataset.id, button.dataset.name)),
    );
    view.querySelectorAll('.toggle').forEach((button) => {
      button.addEventListener('click', async () => {
        const active = button.dataset.active === 'true';
        if (active) {
          const ok = await confirmDialog({
            title: `停用「${esc(button.dataset.name)}」？`,
            body: '停用后该成员现有会话立即失效，无法再登录；历史操作记录和票据归属不会改变。',
            confirmLabel: '停用成员',
          });
          if (!ok) return;
        }
        try {
          await members.update(button.dataset.id, { isActive: !active });
          toast(active ? '成员已停用' : '成员已启用');
          await load();
        } catch (error) {
          toast(error.message, 'error');
        }
      });
    });
    view.querySelectorAll('.remove').forEach((button) => {
      button.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: `移除「${esc(button.dataset.name)}」？`,
          body: '将移除该成员在当前工作空间的访问权限，其会话立即失效。已创建的发票、批次与操作记录保留。',
          confirmLabel: '移除成员',
        });
        if (!ok) return;
        try {
          await members.remove(button.dataset.id);
          toast('成员已移除');
          await load();
        } catch (error) {
          toast(error.message, 'error');
        }
      });
    });
    if (activeId === 'member-search') {
      const searchField = document.getElementById('member-search');
      if (searchField) {
        searchField.focus();
        if (selectionStart !== null) searchField.setSelectionRange(selectionStart, selectionStart);
      }
    }
    void suspended;
  }

  function openNewMember() {
    openFormDialog({
      title: '新增成员',
      description: '新成员会获得当前工作空间的访问权限；已有统一身份的用户可以直接授权。',
      submitLabel: '创建成员',
      body: `<div class="form-grid">
          <div class="field"><label for="new-name">姓名</label>
            <input class="input" id="new-name" name="displayName" maxlength="40" required /></div>
          <div class="field"><label for="new-email">邮箱</label>
            <input class="input" id="new-email" name="email" type="email" required placeholder="name@company.com" /></div>
          <div class="field"><label for="new-password">初始密码（至少 8 位）</label>
            <input class="input" id="new-password" name="password" type="password" minlength="8" required /></div>
          <div class="field"><label for="new-role">角色</label>
            <select class="select" id="new-role" name="role">
              <option value="member">成员</option><option value="admin">管理员</option>
            </select></div>
        </div>`,
      onSubmit: async ({ dialog }) => {
        await members.create({
          email: dialog.querySelector('#new-email').value,
          displayName: dialog.querySelector('#new-name').value,
          password: dialog.querySelector('#new-password').value,
          role: dialog.querySelector('#new-role').value,
        });
        toast('成员已创建');
        await load();
      },
    });
  }

  function openPasswordDialog(id, name) {
    openFormDialog({
      title: `重置「${esc(name)}」的密码`,
      description: '保存后该成员现有会话会立即失效，需要使用新密码重新登录。',
      submitLabel: '重置密码',
      body: `<div class="field"><label for="reset-password">新密码（至少 8 位）</label>
        <input class="input" id="reset-password" type="password" minlength="8" autocomplete="new-password" required /></div>
        <div class="field"><label for="reset-password-confirm">再次输入</label>
        <input class="input" id="reset-password-confirm" type="password" minlength="8" autocomplete="new-password" required /></div>`,
      onSubmit: async ({ dialog }) => {
        const password = dialog.querySelector('#reset-password').value;
        if (password !== dialog.querySelector('#reset-password-confirm').value) {
          throw new Error('两次输入的密码不一致');
        }
        await members.update(id, { password });
        toast('密码已重置，该成员需要重新登录');
      },
    });
  }

  await load();
}
