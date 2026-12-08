import { members } from '../api.js';
import { esc, formatDateTime, toast } from '../util.js';

export async function renderMembers(view, ctx) {
  if (ctx.me.user.role !== 'admin') {
    view.innerHTML = '<div class="banner banner-warn"><div>仅工作空间管理员可以管理成员。</div></div>';
    return;
  }
  const payload = await members.list();
  const items = payload.items;

  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">成员</h1>
        <p class="page-sub">${esc(ctx.me.workspace.name)} · 管理员可管理成员与角色；成员只能访问本工作空间</p>
      </div>
      <button class="btn btn-primary" id="new-member">新增成员</button>
    </div>

    <div class="panel">
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>姓名</th><th>邮箱</th><th>角色</th><th>状态</th><th>加入时间</th><th class="actions">操作</th></tr>
          </thead>
          <tbody>
            ${items
              .map(
                (member) => `
              <tr>
                <td class="row-title">${esc(member.displayName)}${
                  member.id === ctx.me.user.id ? ' <span class="badge badge-muted">我</span>' : ''
                }</td>
                <td>${esc(member.email)}</td>
                <td>
                  <select class="select role-select" data-id="${esc(member.id)}" style="width:auto" ${
                    member.id === ctx.me.user.id ? 'disabled' : ''
                  }>
                    <option value="admin" ${member.role === 'admin' ? 'selected' : ''}>管理员</option>
                    <option value="member" ${member.role === 'member' ? 'selected' : ''}>成员</option>
                  </select>
                </td>
                <td>${member.isActive ? '<span class="badge badge-confirmed">启用</span>' : '<span class="badge badge-muted">停用</span>'}</td>
                <td>${esc(formatDateTime(member.createdAt))}</td>
                <td class="actions">
                  <button class="btn btn-sm reset" data-id="${esc(member.id)}" data-name="${esc(member.displayName)}">重置密码</button>
                  ${
                    member.id === ctx.me.user.id
                      ? ''
                      : `<button class="btn btn-sm toggle" data-id="${esc(member.id)}" data-active="${member.isActive}">
                          ${member.isActive ? '停用' : '启用'}
                        </button>
                        <button class="btn btn-sm btn-danger remove" data-id="${esc(member.id)}" data-name="${esc(
                          member.displayName,
                        )}">移除</button>`
                  }
                </td>
              </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>
      <div class="panel-foot">
        <span class="muted small">共 ${items.length} 名成员 · 成员密码使用 scrypt 散列存储</span>
      </div>
    </div>
  `;

  view.querySelectorAll('.role-select').forEach((select) => {
    select.addEventListener('change', async () => {
      try {
        await members.update(select.dataset.id, { role: select.value });
        toast('角色已更新');
        await renderMembers(view, ctx);
      } catch (error) {
        toast(error.message, 'error');
        await renderMembers(view, ctx);
      }
    });
  });

  view.querySelectorAll('.toggle').forEach((button) => {
    button.addEventListener('click', async () => {
      try {
        await members.update(button.dataset.id, { isActive: button.dataset.active !== 'true' });
        toast('状态已更新');
        await renderMembers(view, ctx);
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  });

  view.querySelectorAll('.remove').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!confirm(`确定移除成员「${button.dataset.name}」？其会话将立即失效。`)) return;
      try {
        await members.remove(button.dataset.id);
        toast('成员已移除');
        await renderMembers(view, ctx);
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  });

  view.querySelectorAll('.reset').forEach((button) => {
    button.addEventListener('click', () => openPasswordDialog(button.dataset.id, button.dataset.name));
  });

  document.getElementById('new-member').addEventListener('click', () => openNewMemberDialog());

  function openPasswordDialog(id, name) {
    const dialog = document.createElement('dialog');
    dialog.innerHTML = `
      <form method="dialog">
        <div class="dialog-head"><h3>重置「${esc(name)}」的密码</h3></div>
        <div class="dialog-body">
          <div class="field"><label for="m-password">新密码（至少 8 位）</label><input class="input" id="m-password" type="password" minlength="8" required /></div>
          <div id="m-error" class="form-error" hidden></div>
        </div>
        <div class="dialog-foot">
          <button class="btn" type="button" data-cancel>取消</button>
          <button class="btn btn-primary" type="submit">重置</button>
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
        await members.update(id, { password: dialog.querySelector('#m-password').value });
        close();
        toast('密码已重置，该成员需要重新登录');
      } catch (error) {
        const box = dialog.querySelector('#m-error');
        box.textContent = error.message;
        box.hidden = false;
      }
    });
    dialog.showModal();
  }

  function openNewMemberDialog() {
    const dialog = document.createElement('dialog');
    dialog.innerHTML = `
      <form method="dialog">
        <div class="dialog-head"><h3>新增成员</h3></div>
        <div class="dialog-body">
          <div class="field"><label for="n-name">姓名</label><input class="input" id="n-name" required maxlength="40" /></div>
          <div class="field"><label for="n-email">邮箱</label><input class="input" id="n-email" type="email" required /></div>
          <div class="field"><label for="n-password">初始密码（至少 8 位）</label><input class="input" id="n-password" type="password" minlength="8" required /></div>
          <div class="field"><label for="n-role">角色</label>
            <select class="select" id="n-role">
              <option value="member">成员</option>
              <option value="admin">管理员</option>
            </select>
          </div>
          <div id="n-error" class="form-error" hidden></div>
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
        await members.create({
          email: dialog.querySelector('#n-email').value,
          displayName: dialog.querySelector('#n-name').value,
          password: dialog.querySelector('#n-password').value,
          role: dialog.querySelector('#n-role').value,
        });
        close();
        toast('成员已创建');
        await renderMembers(view, ctx);
      } catch (error) {
        const box = dialog.querySelector('#n-error');
        box.textContent = error.message;
        box.hidden = false;
      }
    });
    dialog.showModal();
  }
}
