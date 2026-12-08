import { auth } from '../api.js';
import { esc } from '../util.js';

export function renderLogin(root, onSuccess) {
  root.innerHTML = `
    <div class="login-wrap">
      <div class="login-card">
        <div class="login-brand">
          <div class="brand-mark" style="width:42px;height:42px;border-radius:12px;font-size:20px">票</div>
          <div>
            <h1>票夹 · 发票台账</h1>
            <p>数电发票 / 增值税电子发票 · 自托管报销台账</p>
          </div>
        </div>
        <div id="login-error" class="form-error" hidden></div>
        <form id="login-form">
          <div class="field">
            <label for="email">邮箱</label>
            <input class="input" id="email" name="email" type="email" autocomplete="username" required />
          </div>
          <div class="field">
            <label for="password">密码</label>
            <input class="input" id="password" name="password" type="password" autocomplete="current-password" required />
          </div>
          <button class="btn btn-primary" type="submit" style="width:100%;justify-content:center;margin-top:6px">
            登录
          </button>
        </form>
        <p class="login-note">
          默认管理员由部署时的 <code>ADMIN_EMAIL</code> / <code>ADMIN_PASSWORD</code> 创建。
          首次登录后请在「成员」中新增账号并修改默认密码。
        </p>
      </div>
    </div>
  `;

  const form = document.getElementById('login-form');
  const errorBox = document.getElementById('login-error');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorBox.hidden = true;
    const button = form.querySelector('button');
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
  void esc;
}
