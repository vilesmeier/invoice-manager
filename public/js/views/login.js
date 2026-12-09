import { api, auth } from '../api.js';
import { esc } from '../util.js';

const ERROR_MESSAGES = {
  invalid_state: '登录请求已失效（可能已被使用或超时），请重新发起登录。',
  missing_state: '登录回调缺少 state 参数。',
  callback_failed: '统一登录回调失败，请重试或联系管理员。',
  missing_claims: '身份提供商未返回必要的身份信息（sub）。',
  missing_email: '身份提供商未返回邮箱，无法建立账号。',
  issuer_mismatch: '身份提供商的 issuer 与配置不一致，已拒绝登录。',
  identity_conflict: '该邮箱已绑定其他登录身份，系统不会按邮箱自动合并，请联系管理员处理。',
  registration_disabled: '该邮箱尚未加入台账，且管理员关闭了 OIDC 自动注册；请联系管理员添加成员。',
  no_workspace_access: '账号已登录，但尚未加入任何工作空间，请联系管理员授权。',
  account_disabled: '账号已停用，请联系管理员。',
};

export function renderLogin(root, onSuccess) {
  const params = new URLSearchParams(location.search);
  const bindToken = params.get('bind');
  const pending = params.get('login_pending') === '1';
  const errorCode = params.get('login_error');

  root.innerHTML = `<div class="login-wrap"><div class="login-card" id="login-card">
    <div class="login-brand">
      <div class="brand-mark" style="width:42px;height:42px;border-radius:12px;font-size:20px">票</div>
      <div><h1>票夹 · 发票台账</h1><p>数电发票 / 增值税电子发票 · 自托管报销台账</p></div>
    </div>
    <div class="boot" style="padding:24px 0">正在加载登录方式…</div>
  </div></div>`;

  const card = document.getElementById('login-card');

  card.innerHTML = `
    <div class="login-brand">
      <div class="brand-mark" style="width:42px;height:42px;border-radius:12px;font-size:20px">票</div>
      <div><h1>票夹 · 发票台账</h1><p>数电发票 / 增值税电子发票 · 自托管报销台账</p></div>
    </div>

    ${errorCode ? `<div class="form-error">${esc(ERROR_MESSAGES[errorCode] ?? `登录失败：${errorCode}`)}</div>` : ''}
    ${pending ? '<div class="banner banner-info" style="margin-bottom:14px"><div><strong>账号已创建，等待授权</strong>登录成功不等于获得数据权限：请联系工作空间管理员把你加入成员后再登录。</div></div>' : ''}

    ${
      bindToken
        ? `<div class="banner banner-warn" style="margin-bottom:14px"><div><strong>确认绑定统一身份</strong>
             检测到同邮箱的本地账号。为防止误合并，请输入该账号的本地密码确认绑定。</div></div>
           <div id="bind-error" class="form-error" hidden></div>
           <div class="field"><label for="bind-password">本地账号密码</label>
             <input class="input" id="bind-password" type="password" autocomplete="current-password" /></div>
           <button class="btn btn-primary" id="bind-submit" style="width:100%;justify-content:center">确认绑定并登录</button>
           <p class="login-note"><a href="/">返回普通登录</a></p>`
        : '<div id="login-error" class="form-error" hidden></div><div id="auth-options"></div>'
    }

    <p class="login-note" id="login-note"></p>
  `;

  const options = document.getElementById('auth-options');
  const note = document.getElementById('login-note');

  if (bindToken) {
    const button = document.getElementById('bind-submit');
    button.addEventListener('click', async () => {
      const errorBox = document.getElementById('bind-error');
      errorBox.hidden = true;
      button.disabled = true;
      try {
        const result = await api('/api/auth/oidc/bind', {
          method: 'POST',
          body: { token: bindToken, password: document.getElementById('bind-password').value },
        });
        if (result.pendingAccess) {
          location.href = '/?login_pending=1';
          return;
        }
        location.href = '/';
      } catch (error) {
        errorBox.textContent = error.message;
        errorBox.hidden = false;
      } finally {
        button.disabled = false;
      }
    });
    document.getElementById('bind-password')?.focus();
    return;
  }

  void (async () => {
    let config;
    try {
      config = await api('/api/auth/config');
    } catch {
      config = { mode: 'local', localLoginEnabled: true, oidcEnabled: false };
    }

    const parts = [];
    if (config.oidcEnabled) {
      parts.push(`
        <a class="btn btn-primary" href="/api/auth/oidc/start"
           style="width:100%;justify-content:center;text-decoration:none;margin-bottom:12px">
          ${esc(config.oidcButtonLabel || '使用统一登录')}
        </a>
      `);
    }
    if (config.localLoginEnabled) {
      parts.push(`
        ${config.oidcEnabled ? '<div class="muted small" style="text-align:center;margin:6px 0 14px">或使用本地账号密码</div>' : ''}
        <form id="login-form">
          <div class="field"><label for="email">邮箱</label>
            <input class="input" id="email" name="email" type="email" autocomplete="username" required /></div>
          <div class="field"><label for="password">密码</label>
            <input class="input" id="password" name="password" type="password" autocomplete="current-password" required /></div>
          <button class="btn btn-primary" type="submit" style="width:100%;justify-content:center;margin-top:6px">登录</button>
        </form>
      `);
    }
    if (!parts.length) {
      parts.push('<div class="banner banner-error"><div>没有可用的登录方式，请检查 AUTH_MODE 与 OIDC 配置。</div></div>');
    }
    options.innerHTML = parts.join('');

    note.textContent =
      config.oidcEnabled
        ? '已启用统一登录；本地密码登录是否可用由 LOCAL_LOGIN_ENABLED 控制。'
        : '默认管理员由部署时的 ADMIN_EMAIL / ADMIN_PASSWORD 创建。首次登录后请在「成员」中新增账号并修改默认密码。';

    const form = document.getElementById('login-form');
    if (form) {
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const errorBox = document.getElementById('login-error');
        errorBox.hidden = true;
        const button = form.querySelector('button[type="submit"]');
        button.disabled = true;
        try {
          await auth.login(document.getElementById('email').value, document.getElementById('password').value);
          await onSuccess();
        } catch (error) {
          errorBox.textContent = error.message;
          errorBox.hidden = false;
        } finally {
          button.disabled = false;
        }
      });
      document.getElementById('email')?.focus();
    }
  })();
}
