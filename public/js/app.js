import { auth, system } from './api.js';
import { esc, initials, parseHash, toast } from './util.js';
import { icon } from './ui.js';
import { renderLogin } from './views/login.js';
import { renderInbox } from './views/inbox.js';
import { renderDetail } from './views/detail.js';
import { renderProjects } from './views/projects.js';
import { renderBatches } from './views/batches.js';
import { renderBatchDetail } from './views/batch.js';
import { renderMembers } from './views/members.js';
import { renderSettings } from './views/settings.js';
import { renderAssistant } from './views/assistant.js';

const root = document.getElementById('app');
const NAV_ITEMS = [
  { key: 'inbox', href: '#/inbox', label: '台账', icon: 'ledger', group: '工作台' },
  { key: 'projects', href: '#/projects', label: '项目', icon: 'folder', group: '工作台' },
  { key: 'batches', href: '#/batches', label: '报销批次', icon: 'wallet', group: '工作台' },
  { key: 'assistant', href: '#/assistant', label: '助手', icon: 'spark', group: '协作' },
  { key: 'members', href: '#/members', label: '成员', icon: 'users', group: '管理', admin: true },
  { key: 'settings', href: '#/settings', label: '设置', icon: 'settings', group: '管理', admin: true },
];

const ctx = {
  me: null,
  meta: null,
  async reloadMeta() {
    ctx.meta = await system.meta();
    ctx.me = { user: ctx.meta.user, workspace: ctx.meta.workspace };
  },
};

let hashListenerBound = false;
let moreDialog = null;

function iconMark(size = 32) {
  return `<span class="brand-mark" aria-hidden="true">
    <svg width="${size}" height="${size}" viewBox="0 0 40 40" fill="none">
      <rect x="3" y="3" width="34" height="34" rx="10" fill="currentColor" opacity=".12"/>
      <path d="M13 10h14v20l-3.5-2-3.5 2-3.5-2L13 30z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
      <path d="M17 16h6M17 20h6M17 24h3.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    </svg>
  </span>`;
}

function navLink(item, currentKey) {
  const active = currentKey === item.key;
  return `<a class="nav-link${active ? ' is-active' : ''}" href="${item.href}" title="${esc(item.label)}"
    aria-label="${esc(item.label)}" data-nav="${item.key}" ${active ? 'aria-current="page"' : ''}>
    ${icon(item.icon, 19)}<span class="nav-link-label">${esc(item.label)}</span>
    ${active ? '<span class="nav-active-bar" aria-hidden="true"></span>' : ''}
  </a>`;
}

function renderShell() {
  document.body.classList.remove('is-auth');
  const { user, workspace } = ctx.me;
  const isAdmin = user.role === 'admin';
  const visibleItems = NAV_ITEMS.filter((item) => !item.admin || isAdmin);
  const groups = ['工作台', '协作', '管理'];
  const navHtml = groups
    .map((group) => {
      const items = visibleItems.filter((item) => item.group === group);
      if (!items.length) return '';
      return `<div class="nav-group">
        <div class="nav-group-label">${group}</div>
        ${items.map((item) => navLink(item, '')).join('')}
      </div>`;
    })
    .join('');

  root.innerHTML = `
    <a class="skip-link" href="#view">跳到主要内容</a>
    <div class="app-frame">
      <aside class="sidebar" aria-label="主导航">
        <div class="sidebar-top">
          <a class="brand" href="#/inbox" aria-label="票夹 · 台账首页">
            ${iconMark(36)}
            <span class="brand-type"><strong>票夹</strong><small>INVOICE LEDGER</small></span>
          </a>
          <div class="workspace-card" title="当前工作空间">
            <span class="workspace-avatar">${esc(initials(workspace.name))}</span>
            <span class="workspace-text"><span class="workspace-kicker">当前工作空间</span><strong>${esc(
              workspace.name,
            )}</strong></span>
            ${icon('shield', 15, 'workspace-shield')}
          </div>
        </div>
        <nav class="side-nav">${navHtml}</nav>
        <div class="sidebar-foot">
          <div class="side-user">
            <span class="avatar">${esc(initials(user.name))}</span>
            <span class="side-user-text">
              <strong>${esc(user.name)}</strong>
              <small>${isAdmin ? '工作空间管理员' : '成员'}</small>
            </span>
            <button class="icon-btn" type="button" id="logout" aria-label="退出登录" title="退出登录">${icon(
              'logout',
              17,
            )}</button>
          </div>
          <div class="sidebar-meta"><span>v${esc(ctx.meta.version ?? '')}</span><span>自托管</span></div>
        </div>
      </aside>

      <div class="app-main">
        <header class="contextbar">
          <div class="context-left">
            <a class="context-brand" href="#/inbox" aria-label="票夹首页">${iconMark(26)}</a>
            <div class="crumb" aria-label="当前位置">
              <span class="crumb-workspace">${esc(workspace.name)}</span>
              <span class="crumb-sep" aria-hidden="true">/</span>
              <span class="crumb-current" id="crumb-current">台账</span>
            </div>
          </div>
          <div class="context-right">
            <span class="context-note">${icon('lock', 13)}仅本工作空间可见</span>
            <span class="context-user">${esc(user.name)}</span>
          </div>
        </header>
        <main id="view" class="view-root" tabindex="-1"><div class="page-loading"><span class="spinner"></span>正在加载…</div></main>
      </div>
    </div>

    <nav class="mobile-nav" aria-label="移动端主导航">
      ${visibleItems
        .filter((item) => ['inbox', 'projects', 'batches', 'assistant'].includes(item.key))
        .map(
          (item) => `<a href="${item.href}" class="mobile-nav-link" data-nav="${item.key}">
            ${icon(item.icon, 21)}<span>${item.key === 'batches' ? '报销' : esc(item.label)}</span>
          </a>`,
        )
        .join('')}
      <button class="mobile-nav-link" type="button" id="mobile-more" aria-haspopup="dialog">${icon(
        'more-horizontal',
        21,
      )}<span>更多</span></button>
    </nav>

    <dialog id="mobile-more-dialog" class="dialog mobile-more-dialog" aria-label="更多导航">
      <div class="dialog-head">
        <div><h3>更多</h3><p>${esc(workspace.name)} · ${isAdmin ? '工作空间管理员' : '成员'}</p></div>
        <button class="icon-btn" type="button" data-mobile-close aria-label="关闭">${icon('close', 18)}</button>
      </div>
      <div class="mobile-more-user">
        <span class="avatar avatar-lg">${esc(initials(user.name))}</span>
        <div><strong>${esc(user.name)}</strong><span>${esc(user.email)}</span></div>
      </div>
      <div class="mobile-more-links">
        ${visibleItems
          .map(
            (item) => `<a href="${item.href}" class="mobile-more-link" data-mobile-link>
              ${icon(item.icon, 18)}<span>${esc(item.label)}</span>${icon('chevron-right', 15)}
            </a>`,
          )
          .join('')}
        <button class="mobile-more-link is-danger" type="button" id="mobile-logout">
          ${icon('logout', 18)}<span>退出登录</span>
        </button>
      </div>
    </dialog>
  `;

  document.getElementById('logout').addEventListener('click', logout);
  const mobileLogout = document.getElementById('mobile-logout');
  if (mobileLogout) mobileLogout.addEventListener('click', logout);

  moreDialog = document.getElementById('mobile-more-dialog');
  document.getElementById('mobile-more').addEventListener('click', () => {
    closeMore();
    moreDialog.showModal();
  });
  moreDialog.querySelectorAll('[data-mobile-close]').forEach((button) => {
    button.addEventListener('click', closeMore);
  });
  moreDialog.querySelectorAll('[data-mobile-link]').forEach((link) => {
    link.addEventListener('click', closeMore);
  });

  if (!hashListenerBound) {
    window.addEventListener('hashchange', route);
    hashListenerBound = true;
  }
  route();
}

function closeMore() {
  if (moreDialog?.open) moreDialog.close();
}

function logout() {
  void (async () => {
    await auth.logout().catch(() => undefined);
    location.hash = '';
    closeMore();
    await boot();
  })();
}

function setActiveNav(key) {
  const moreActive = ['members', 'settings'].includes(key);
  document.querySelectorAll('.nav-link, .mobile-nav-link').forEach((link) => {
    const active = link.dataset.nav === key;
    link.classList.toggle('is-active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  document.getElementById('mobile-more')?.classList.toggle('is-active', moreActive);
}

function setCrumb(label) {
  const element = document.getElementById('crumb-current');
  if (element) element.textContent = label;
}

function loadingView() {
  return `<div class="page-loading"><span class="spinner"></span>正在加载…</div>`;
}

function errorView(view, error, retry) {
  view.innerHTML = `<div class="standalone-state">
    <div class="empty-icon danger">${icon('alert-circle', 24)}</div>
    <h1>页面没有加载完成</h1>
    <p>${esc(error?.message ?? '发生了未知错误，请重试。')}</p>
    <div class="state-actions">
      <button class="btn btn-primary" type="button" data-error-retry>${icon('refresh', 15)}重试</button>
      <a class="btn" href="#/inbox">${icon('arrow-left', 15)}返回台账</a>
    </div>
  </div>`;
  view.querySelector('[data-error-retry]')?.addEventListener('click', retry);
}

async function route() {
  const view = document.getElementById('view');
  if (!view) return;
  closeMore();
  const { segments, params } = parseHash();
  const section = segments[0] ?? 'inbox';
  const isAdmin = ctx.me?.user.role === 'admin';
  let navKey = 'inbox';
  let crumb = '台账';

  view.innerHTML = loadingView();
  view.setAttribute('aria-busy', 'true');
  window.scrollTo({ top: 0, behavior: 'instant' });

  try {
    if (section === 'invoices' && segments[1]) {
      navKey = 'inbox';
      crumb = '台账 / 发票核对';
      await renderDetail(view, ctx, segments[1], { from: params.get('from') ?? '' });
    } else if (section === 'batches' && segments[1]) {
      navKey = 'batches';
      crumb = '报销批次 / 批次详情';
      await renderBatchDetail(view, ctx, segments[1]);
    } else if (section === 'batches') {
      navKey = 'batches';
      crumb = '报销批次';
      await renderBatches(view, ctx);
    } else if (section === 'projects' && segments[1]) {
      navKey = 'projects';
      crumb = '项目 / 项目台账';
      await renderInbox(view, ctx, { lockedProjectId: segments[1], projectMode: true });
    } else if (section === 'projects') {
      navKey = 'projects';
      crumb = '项目';
      await renderProjects(view, ctx);
    } else if (section === 'assistant') {
      navKey = 'assistant';
      crumb = '台账助手';
      await renderAssistant(view, ctx);
    } else if (section === 'members') {
      navKey = 'members';
      crumb = '成员管理';
      if (!isAdmin) {
        const { renderForbidden } = await import('./views/forbidden.js');
        renderForbidden(view, '成员管理');
      } else {
        await renderMembers(view, ctx);
      }
    } else if (section === 'settings') {
      navKey = 'settings';
      crumb = '设置';
      if (!isAdmin) {
        const { renderForbidden } = await import('./views/forbidden.js');
        renderForbidden(view, '设置');
      } else {
        await renderSettings(view, ctx);
      }
    } else {
      navKey = 'inbox';
      await renderInbox(view, ctx, {});
    }
    setActiveNav(navKey);
    setCrumb(crumb);
    document.title = `${crumb.replace(/\s*\/\s*.*$/, '')} · 票夹`;
    view.focus({ preventScroll: true });
    view.setAttribute('aria-busy', 'false');
  } catch (error) {
    if (error?.status === 401) {
      await boot();
      return;
    }
    if (error?.status === 403) {
      const { renderForbidden } = await import('./views/forbidden.js');
      renderForbidden(view, crumb);
      view.setAttribute('aria-busy', 'false');
      return;
    }
    view.setAttribute('aria-busy', 'false');
    errorView(view, error, () => void route());
  }
}

async function boot() {
  try {
    const [me] = await Promise.all([auth.me(), system.meta().then((meta) => (ctx.meta = meta))]);
    ctx.me = { user: ctx.meta.user, workspace: ctx.meta.workspace, sessionUser: me.user ?? null };
    if (!location.hash) {
      history.replaceState(null, '', `${location.pathname}${location.search}#/inbox`);
    }
    renderShell();
  } catch (error) {
    if (error?.status === 401 || !error?.status) {
      renderLogin(root, async () => {
        await boot();
        toast('已登录');
      });
      return;
    }
    root.innerHTML = `<div class="boot-failure"><h1>暂时无法连接工作空间</h1><p>${esc(
      error.message,
    )}</p><button class="btn btn-primary" id="boot-retry">重试</button></div>`;
    document.getElementById('boot-retry')?.addEventListener('click', () => void boot());
  }
}

void boot();
