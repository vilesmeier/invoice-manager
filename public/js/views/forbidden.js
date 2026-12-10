import { icon } from '../ui.js';

export function renderForbidden(view, section) {
  document.body.classList.remove('is-auth');
  view.innerHTML = `<div class="standalone-state">
    <div class="empty-icon">${icon('lock', 24)}</div>
    <h1>没有访问权限</h1>
    <p>「${section}」仅工作空间管理员可以访问。当前账号仍是成员，台账、项目、报销批次和导出能力不受影响。</p>
    <div class="state-actions">
      <a class="btn btn-primary" href="#/inbox">${icon('ledger', 15)}返回台账</a>
      <a class="btn" href="#/projects">${icon('folder', 15)}查看项目</a>
    </div>
  </div>`;
}
