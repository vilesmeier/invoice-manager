import { auth, system } from './api.js';
import { toast } from './util.js';
import { renderLogin } from './views/login.js';
import { renderInbox } from './views/inbox.js';
import { renderDetail } from './views/detail.js';
import { renderProjects } from './views/projects.js';
import { renderBatchDetail } from './views/batch.js';
import { renderMembers } from './views/members.js';
import { renderSettings } from './views/settings.js';
import { renderAssistant } from './views/assistant.js';

const root = document.getElementById('app');
const ctx = {
  me: null,
  meta: null,
  async reloadMeta() {
    ctx.meta = await system.meta();
    ctx.me = { user: ctx.meta.user, workspace: ctx.meta.workspace };
  },
};

function renderShell() {
  const { user, workspace } = ctx.me;
  const isAdmin = user.role === 'admin';
  root.innerHTML = `
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark">票</div>
        <div>票夹<small>${workspace.name}</small></div>
      </div>
      <nav class="nav">
        <a href="#/inbox" data-nav="inbox">台账</a>
        <a href="#/projects" data-nav="projects">项目</a>
        <a href="#/assistant" data-nav="assistant">助手</a>
        
        ${isAdmin ? '<a href="#/members" data-nav="members">成员</a>' : ''}
      </nav>
      <div class="topbar-right">
        <div class="user-chip">
          <div class="avatar">${user.name.slice(0, 1).toUpperCase()}</div>
          <div>
            <div style="font-size:12.5px;color:var(--ink)">${user.name}</div>
            <div style="font-size:11px">${isAdmin ? '工作空间管理员' : '成员'}</div>
          </div>
        </div>
        <button class="btn btn-sm btn-ghost" id="logout">退出</button>
      </div>
    </header>
    <main id="view"></main>
  `;

  document.getElementById('logout').addEventListener('click', async () => {
    await auth.logout().catch(() => undefined);
    location.hash = '';
    boot();
  });
  window.addEventListener('hashchange', route);
  route();
}

function setActiveNav(key) {
  document.querySelectorAll('[data-nav]').forEach((link) => {
    link.classList.toggle('active', link.dataset.nav === key);
  });
}

async function route() {
  const view = document.getElementById('view');
  if (!view) return;
  const raw = (location.hash || '#/inbox').replace(/^#/, '');
  const segments = raw.split('/').filter(Boolean);
  try {
    if (segments[0] === 'invoices' && segments[1]) {
      setActiveNav('inbox');
      await renderDetail(view, ctx, segments[1]);
      return;
    }
    if (segments[0] === 'batches' && segments[1]) {
      setActiveNav('projects');
      await renderBatchDetail(view, ctx, segments[1]);
      return;
    }
    if (segments[0] === 'projects' && segments[1]) {
      setActiveNav('projects');
      await renderInbox(view, ctx, { lockedProjectId: segments[1], projectMode: true });
      return;
    }
    if (segments[0] === 'projects') {
      setActiveNav('projects');
      await renderProjects(view, ctx);
      return;
    }
    if (segments[0] === 'members') {
      setActiveNav('members');
      await renderMembers(view, ctx);
      return;
    }
    if (segments[0] === 'settings') {
      setActiveNav('settings');
      await renderSettings(view, ctx);
      return;
    }
    if (segments[0] === 'assistant') {
      setActiveNav('assistant');
      await renderAssistant(view, ctx);
      return;
    }
    setActiveNav('inbox');
    await renderInbox(view, ctx, {});
  } catch (error) {
    if (error.status === 401) {
      boot();
      return;
    }
    view.innerHTML = `<div class="banner banner-error"><div><strong>页面加载失败</strong>${error.message}</div></div>`;
  }
}

async function boot() {
  try {
    const me = await auth.me();
    const meta = await system.meta();
    ctx.me = { user: meta.user, workspace: meta.workspace };
    ctx.meta = meta;
    void me;
    if (!location.hash) location.hash = '#/inbox';
    renderShell();
  } catch {
    renderLogin(root, async () => {
      await boot();
      toast('登录成功');
    });
  }
}

void boot();
