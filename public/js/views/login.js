import { api, auth } from '../api.js';
import { esc } from '../util.js';
import { icon } from '../ui.js';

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

function authError(message) {
  return `<div class="form-error" role="alert">${icon('alert-circle', 14)}<span>${esc(message)}</span></div>`;
}

function storyMarkup() {
  return `<section class="auth-story" aria-label="产品简介">
    <div class="auth-brand">
      <span class="auth-brand-mark" aria-hidden="true">
        <svg width="34" height="34" viewBox="0 0 40 40" fill="none">
          <rect x="3" y="3" width="34" height="34" rx="10" fill="currentColor" opacity=".14"/>
          <path d="M13 10h14v20l-3.5-2-3.5 2-3.5-2L13 30z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
          <path d="M17 16h6M17 20h6M17 24h3.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
      </span>
      <span class="auth-brand-type"><strong>票夹</strong><small>INVOICE LEDGER</small></span>
    </div>

    <div class="auth-story-copy">
      <div class="eyebrow">自托管 · 发票核对与报销台账</div>
      <h1>把票据从上传，<br />送到清楚的账上。</h1>
      <p>识别、核对、归类、报销与到账在同一条工作流里完成。每张票的原件、字段来源和操作记录都可以追溯。</p>
    </div>

    <div class="auth-visual" aria-hidden="true">
      <div class="auth-sheet">
        <div class="auth-sheet-top">
          <span class="auth-sheet-chip">原件</span>
          <span class="auth-sheet-no">NO. 2531 •••• 5678</span>
        </div>
        <div class="auth-sheet-lines">
          <span style="width: 58%"></span><span style="width: 42%"></span><span style="width: 72%"></span>
        </div>
        <div class="auth-sheet-amount"><small>价税合计</small><strong>¥ —</strong></div>
        <div class="auth-flow">
          <span class="is-done">${icon('check', 11)}核对</span>
          <i></i><span class="is-done">${icon('check', 11)}归类</span>
          <i></i><span>报销</span><i></i><span class="is-muted">到账</span>
        </div>
      </div>
      <div class="auth-stamp">逐票可追溯</div>
    </div>

    <ul class="auth-points">
      <li>${icon('shield', 15)}原件与字段来源靠近展示，冲突不藏在角落</li>
      <li>${icon('wallet', 15)}项目、批次、导出共用同一套金额口径</li>
      <li>${icon('users', 15)}成员权限与工作空间边界由服务端判定</li>
    </ul>
    <p class="auth-story-foot">数据保存在本次部署中，不发送到无关服务。</p>
  </section>`;
}

export function renderLogin(root, onSuccess) {
  document.body.classList.add('is-auth');
  const params = new URLSearchParams(location.search);
  const bindToken = params.get('bind');
  const pending = params.get('login_pending') === '1';
  const errorCode = params.get('login_error');

  root.innerHTML = `<div class="auth-page">
    ${storyMarkup()}
    <section class="auth-panel">
      <div class="auth-panel-inner" id="login-card">
        <div class="auth-panel-loading"><span class="spinner"></span>正在加载登录方式…</div>
      </div>
      <p class="auth-panel-foot">自托管发票台账 · 登录仅用于本工作空间</p>
    </section>
  </div>`;

  const card = document.getElementById('login-card');

  if (bindToken) {
    card.innerHTML = `
      <div class="auth-form-head">
        <div class="eyebrow">统一身份</div>
        <h2>确认绑定本地账号</h2>
        <p>该邮箱已存在于台账。为防止误合并，请输入原本地账号的密码确认绑定。</p>
      </div>
      ${pending ? `<div class="notice notice-warn">${icon('clock', 16)}<div><strong>账号已创建，等待授权</strong>登录成功不等于获得数据权限，请联系工作空间管理员加入成员。</div></div>` : ''}
      <div class="form-error" data-bind-error role="alert" hidden></div>
      <form id="bind-form" class="auth-form">
        <div class="field">
          <label for="bind-password">本地账号密码</label>
          <div class="input-with-action">
            <input class="input" id="bind-password" type="password" autocomplete="current-password" required />
            <button class="input-action" type="button" data-reveal="bind-password" aria-label="显示密码">${icon('eye', 16)}</button>
          </div>
        </div>
        <button class="btn btn-primary btn-lg btn-block" type="submit" id="bind-submit">确认绑定并登录</button>
      </form>
      <p class="auth-note"><a href="/">返回普通登录</a></p>
    `;
    card.querySelectorAll('[data-reveal]').forEach((button) => {
      button.addEventListener('click', () => {
        const input = document.getElementById(button.dataset.reveal);
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        button.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
      });
    });
    const form = document.getElementById('bind-form');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const errorBox = card.querySelector('[data-bind-error]');
      errorBox.hidden = true;
      const button = document.getElementById('bind-submit');
      button.disabled = true;
      button.textContent = '正在绑定…';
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
        errorBox.innerHTML = `${icon('alert-circle', 14)}<span>${esc(error.message)}</span>`;
        errorBox.hidden = false;
        button.disabled = false;
        button.textContent = '确认绑定并登录';
      }
    });
    document.getElementById('bind-password')?.focus();
    return;
  }

  card.innerHTML = `
    <div class="auth-form-head">
      <div class="eyebrow">登录</div>
      <h2>进入工作空间</h2>
      <p>使用工作空间账号登录。没有账号请联系管理员添加成员。</p>
    </div>
    ${errorCode ? authError(ERROR_MESSAGES[errorCode] ?? `登录失败：${errorCode}`) : ''}
    ${
      pending
        ? `<div class="notice notice-warn">${icon('clock', 16)}<div><strong>账号已创建，等待授权</strong>请联系工作空间管理员把你加入成员后再登录。</div></div>`
        : ''
    }
    <div class="form-error" id="login-error" role="alert" hidden></div>
    <div id="auth-options"><div class="auth-panel-loading small"><span class="spinner"></span>正在读取登录配置…</div></div>
    <p class="auth-note" id="login-note"></p>
  `;

  card.querySelectorAll('[data-reveal]').forEach((button) => {
    button.addEventListener('click', () => {
      const input = document.getElementById(button.dataset.reveal);
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.innerHTML = icon(show ? 'eye' : 'eye', 16);
      button.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
    });
  });

  void (async () => {
    let config;
    try {
      config = await api('/api/auth/config');
    } catch {
      config = { mode: 'local', localLoginEnabled: true, oidcEnabled: false };
    }

    const parts = [];
    if (config.oidcEnabled) {
      parts.push(`<a class="btn btn-primary btn-lg btn-block" href="/api/auth/oidc/start">
        ${icon('arrow-up-right', 16)}${esc(config.oidcButtonLabel || '使用统一登录')}
      </a>`);
    }
    if (config.localLoginEnabled) {
      parts.push(`
        ${config.oidcEnabled ? '<div class="auth-divider"><span>或使用本地账号</span></div>' : ''}
        <form id="login-form" class="auth-form">
          <div class="field">
            <label for="email">邮箱</label>
            <input class="input" id="email" name="email" type="email" autocomplete="username"
              inputmode="email" placeholder="name@company.com" required />
          </div>
          <div class="field">
            <label for="password">密码</label>
            <div class="input-with-action">
              <input class="input" id="password" name="password" type="password" autocomplete="current-password" required />
              <button class="input-action" type="button" data-reveal="password" aria-label="显示密码">${icon('eye', 16)}</button>
            </div>
          </div>
          <button class="btn btn-primary btn-lg btn-block" type="submit" id="login-submit">登录</button>
        </form>
      `);
    }
    if (!parts.length) {
      parts.push(`<div class="notice notice-danger">${icon('alert-circle', 16)}<div>没有可用的登录方式，请检查 AUTH_MODE 与 OIDC 配置。</div></div>`);
    }
    const options = document.getElementById('auth-options');
    options.innerHTML = parts.join('');

    const note = document.getElementById('login-note');
    note.textContent = config.oidcEnabled
      ? '已启用统一登录；本地密码登录是否可用由部署配置控制。'
      : '默认管理员由部署时创建。首次登录后请在成员管理中新增账号并修改初始密码。';

    options.querySelectorAll('[data-reveal]').forEach((button) => {
      button.addEventListener('click', () => {
        const input = document.getElementById(button.dataset.reveal);
        if (!input) return;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        button.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
      });
    });

    const form = document.getElementById('login-form');
    if (form) {
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const errorBox = document.getElementById('login-error');
        errorBox.hidden = true;
        const button = document.getElementById('login-submit');
        button.disabled = true;
        button.innerHTML = '<span class="spinner"></span>正在登录…';
        try {
          await auth.login(
            document.getElementById('email').value,
            document.getElementById('password').value,
          );
          await onSuccess();
        } catch (error) {
          errorBox.innerHTML = `${icon('alert-circle', 14)}<span>${esc(error.message)}</span>`;
          errorBox.hidden = false;
          button.disabled = false;
          button.textContent = '登录';
          document.getElementById('password')?.select();
        }
      });
      document.getElementById('email')?.focus();
    }
  })();
}
