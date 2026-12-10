import { api } from '../api.js';
import { esc, toast } from '../util.js';
import { icon, statusBadge } from '../ui.js';

const PROMPTS = [
  '现在有哪些待到账？',
  '按项目汇总已确认发票',
  '最近有哪些待核对的发票？',
  '解释一下疑似重复的发票',
];

function normalizeLinkUrl(url) {
  if (!url) return '#';
  try {
    const parsed = new URL(url, location.origin);
    if (parsed.origin === location.origin) return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return parsed.href;
  } catch {
    return url;
  }
}

function linkIcon(type) {
  if (type === 'invoice') return 'receipt';
  if (type === 'project') return 'folder';
  return 'link';
}

function replyMessage(reply, question) {
  return {
    role: 'assistant',
    reply,
    question,
    suggestions: (reply.suggestions ?? []).map((suggestion) => ({ ...suggestion, confirmed: false })),
  };
}

function renderMessage(message, index) {
  if (message.role === 'user') {
    return `<div class="chat-msg chat-msg-user">
      <span class="chat-avatar">${icon('user', 13)}</span>
      <div class="chat-body">
        <div class="chat-meta">你</div>
        <div class="chat-bubble">${esc(message.text)}</div>
      </div>
    </div>`;
  }
  if (message.role === 'error') {
    return `<div class="chat-msg chat-msg-assistant chat-msg-error">
      <span class="chat-avatar">${icon('alert', 13)}</span>
      <div class="chat-body">
        <div class="chat-meta">助手</div>
        <div class="chat-bubble">${esc(message.text)}</div>
        <div style="margin-top:6px"><button class="btn btn-sm" type="button" data-retry-message="${index}">${icon(
          'refresh',
          13,
        )}重试这次提问</button></div>
      </div>
    </div>`;
  }
  const reply = message.reply;
  const links = reply.links ?? [];
  const suggestions = message.suggestions ?? [];
  const warnings = reply.warnings ?? [];
  return `<div class="chat-msg chat-msg-assistant">
    <span class="chat-avatar">${icon('spark', 13)}</span>
    <div class="chat-body">
      <div class="chat-meta">助手</div>
      <div class="chat-bubble">${esc(reply.answer ?? '没有返回文本')}</div>
      ${
        links.length
          ? `<div class="chat-sources"><span class="sr-only">来源票据</span>${links
              .map(
                (link) =>
                  `<a class="source-link" href="${esc(normalizeLinkUrl(link.url))}">${icon(
                    linkIcon(link.type),
                    12,
                  )}${esc(link.label)}</a>`,
              )
              .join('')}</div>`
          : ''
      }
      ${
        suggestions.length
          ? `<div class="chat-suggestions">${suggestions
              .map(
                (suggestion, suggestionIndex) => `<div class="suggestion">
                  <div class="suggestion-title">建议：${esc(suggestion.name)}</div>
                  <div class="suggestion-reasons">依据：${esc(
                    (suggestion.reasons ?? []).join('、') || '票面信息匹配',
                  )}</div>
                  <button class="btn btn-sm btn-accent confirm-suggestion" type="button"
                    data-message="${index}" data-suggestion="${suggestionIndex}"
                    data-project="${esc(suggestion.projectId)}" ${
                      suggestion.confirmed ? 'disabled' : ''
                    }>${suggestion.confirmed ? '已归入该项目' : '确认归入该项目'}</button>
                </div>`,
              )
              .join('')}</div>`
          : ''
      }
      ${warnings.length ? `<div class="chat-warnings">提示：${esc(warnings.join('；'))}</div>` : ''}
    </div>
  </div>`;
}

export async function renderAssistant(view, ctx) {
  let status = { enabled: false, model: null };
  let statusError = false;
  try {
    status = await api('/api/assistant/status');
  } catch {
    statusError = true;
  }

  const state = {
    messages: [],
    pending: false,
    lastQuestion: '',
    status,
  };

  view.innerHTML = `<div class="page assistant-page">
    <header class="page-head">
      <div class="page-head-row">
        <div class="page-head-text">
          <div class="eyebrow">协作 · 台账助手</div>
          <h1 class="page-title">台账助手</h1>
          <p class="page-desc">用自然语言查询发票、待到账、项目汇总与查重解释。金额由后端汇总；归类建议必须由你确认后才会写入。</p>
        </div>
        <div class="page-actions">
          ${statusBadge(
            status.enabled ? 'active' : 'reversed',
            status.enabled ? `模型：${status.model ?? '已启用'}` : '内置查询（未启用模型）',
            { tone: status.enabled ? 'success' : 'neutral' },
          )}
        </div>
      </div>
    </header>

    ${
      statusError
        ? `<div class="notice notice-warn" style="margin-bottom:12px">${icon('alert', 16)}<div>助手状态读取失败，仍可以使用内置查询；如果持续失败，请检查网络或服务。</div></div>`
        : ''
    }

    <div class="assistant-layout">
      <section class="chat-panel" aria-label="台账助手对话">
        <div class="chat-head">
          <span class="empty-icon" style="width:30px;height:30px;border-radius:8px;margin:0">${icon(
            'spark',
            15,
          )}</span>
          <h2>对话</h2>
          <span class="spacer"></span>
          <span class="small muted">${status.enabled ? '只发送问题与工具查询所需字段' : '内置规则查询 · 不调用外部模型'}</span>
          <button class="btn btn-sm btn-ghost" type="button" id="clear-chat">${icon('refresh', 13)}清空</button>
        </div>
        <div class="chat-log" id="chat-log" aria-live="polite">
          ${
            state.messages.length
              ? ''
              : `<div class="chat-empty">
                  <div class="empty-icon">${icon('spark', 22)}</div>
                  <h3>从一张票或一段时间开始</h3>
                  <p>助手只读取当前工作空间的数据。它不会修改票据；归类建议需要你确认，确认后才会写入。</p>
                  <div class="prompt-chips">${PROMPTS.map(
                    (prompt) =>
                      `<button class="prompt-chip" type="button" data-prompt="${esc(prompt)}">${esc(
                        prompt,
                      )}</button>`,
                  ).join('')}</div>
                </div>`
          }
        </div>
        <div class="composer">
          <div class="composer-box">
            <label class="sr-only" for="assistant-input">向台账助手提问</label>
            <textarea id="assistant-input" rows="1" maxlength="2000"
              placeholder="例如：现在有哪些待到账？餐饮项目 2025-03 的发票？"></textarea>
            <button class="btn btn-primary" type="button" id="assistant-send">${icon(
              'send',
              14,
            )}发送</button>
          </div>
          <div class="composer-hint">
            <span>Enter 发送 · Shift + Enter 换行</span>
            <span class="spacer"></span>
            <span>${status.enabled ? '外部模型已启用' : '内置查询模式'}</span>
          </div>
        </div>
      </section>

      <aside class="assistant-side">
        <section class="side-card">
          <div class="side-card-head">可以问什么</div>
          <div class="side-card-body">
            <ul class="capability-list">
              <li>${icon('wallet', 14)}待到账、已到账与项目汇总</li>
              <li>${icon('search', 14)}按票号、销售方、日期与状态查票据</li>
              <li>${icon('copy', 14)}解释疑似重复与金额差异</li>
              <li>${icon('folder', 14)}为单张票给出归类建议</li>
            </ul>
          </div>
        </section>
        <section class="side-card">
          <div class="side-card-head">数据边界</div>
          <div class="side-card-body">
            <div class="capability-list">
              <li>${icon('lock', 14)}查询自动限定在当前工作空间，不能跨空间读取。</li>
              <li>${icon('shield', 14)}${
                status.enabled
                  ? '启用外部模型时，只发送问题和工具查询所需的结构化字段，不发送 PDF 或 OCR 全文。'
                  : '当前未启用外部模型，使用内置规则完成同样的受权限约束查询。'
              }</li>
              <li>${icon('user', 14)}归类建议只是建议；写入前必须由你确认。</li>
            </div>
          </div>
        </section>
        <section class="side-card">
          <div class="side-card-head">票据来源</div>
          <div class="side-card-body">
            回复中的「来源」会链接到产生该结论的发票或项目。打开票据后，仍以原件和核对字段为准。
          </div>
        </section>
      </aside>
    </div>
  </div>`;

  const log = view.querySelector('#chat-log');
  const input = view.querySelector('#assistant-input');
  const sendButton = view.querySelector('#assistant-send');
  const clearButton = view.querySelector('#clear-chat');

  function renderLog() {
    if (!state.messages.length) {
      log.innerHTML = `<div class="chat-empty">
        <div class="empty-icon">${icon('spark', 22)}</div>
        <h3>从一张票或一段时间开始</h3>
        <p>助手只读取当前工作空间的数据。它不会修改票据；归类建议需要你确认，确认后才会写入。</p>
        <div class="prompt-chips">${PROMPTS.map(
          (prompt) => `<button class="prompt-chip" type="button" data-prompt="${esc(prompt)}">${esc(prompt)}</button>`,
        ).join('')}</div>
      </div>`;
    } else {
      log.innerHTML = state.messages.map(renderMessage).join('');
      if (state.pending) {
        log.insertAdjacentHTML(
          'beforeend',
          `<div class="chat-msg chat-msg-assistant" id="typing-indicator">
            <span class="chat-avatar">${icon('spark', 13)}</span>
            <div class="chat-body"><div class="chat-meta">助手</div>
              <div class="chat-bubble typing"><i></i><i></i><i></i></div>
            </div>
          </div>`,
        );
      }
    }
    bindLogEvents();
    log.scrollTop = log.scrollHeight;
  }

  function bindLogEvents() {
    log.querySelectorAll('[data-prompt]').forEach((button) => {
      button.addEventListener('click', () => {
        input.value = button.dataset.prompt;
        input.focus();
        void send();
      });
    });
    log.querySelectorAll('[data-retry-message]').forEach((button) => {
      button.addEventListener('click', () => {
        const index = Number(button.dataset.retryMessage);
        const errorMessage = state.messages[index];
        if (!errorMessage) return;
        state.messages = state.messages.filter((_, idx) => idx !== index).map((message) => message);
        renderLog();
        void send(errorMessage.question, { appendUser: false });
      });
    });
    log.querySelectorAll('.confirm-suggestion').forEach((button) => {
      button.addEventListener('click', async () => {
        const message = state.messages[Number(button.dataset.message)];
        const suggestion = message?.suggestions?.[Number(button.dataset.suggestion)];
        if (!message || !suggestion || suggestion.confirmed) return;
        const invoiceId = (message.reply.links ?? []).find((link) => link.type === 'invoice')?.id;
        if (!invoiceId) {
          toast('回复里没有可归类的发票来源', 'error');
          return;
        }
        button.disabled = true;
        button.textContent = '正在归入…';
        try {
          await api('/api/invoices/bulk/project', {
            method: 'POST',
            body: { invoiceIds: [invoiceId], projectId: suggestion.projectId },
          });
          suggestion.confirmed = true;
          toast('已归入项目');
          renderLog();
        } catch (error) {
          toast(error.message, 'error');
          button.disabled = false;
          button.textContent = '确认归入该项目';
        }
      });
    });
  }

  function setPending(pending) {
    state.pending = pending;
    sendButton.disabled = pending;
    input.disabled = pending;
    sendButton.innerHTML = pending
      ? '<span class="spinner"></span>查询中'
      : `${icon('send', 14)}发送`;
  }

  async function send(questionOverride = '', options = {}) {
    const question = String(questionOverride || input.value).trim();
    if (!question || state.pending) return;
    if (options.appendUser !== false) {
      state.messages.push({ role: 'user', text: question });
      input.value = '';
      input.style.height = 'auto';
    }
    state.lastQuestion = question;
    state.pending = true;
    setPending(true);
    renderLog();
    try {
      const reply = await api('/api/assistant/chat', { method: 'POST', body: { message: question } });
      state.messages.push(replyMessage(reply, question));
    } catch (error) {
      state.messages.push({ role: 'error', text: error.message, question });
    } finally {
      state.pending = false;
      setPending(false);
      renderLog();
      input.focus();
    }
  }

  sendButton.addEventListener('click', () => void send());
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  });
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 110)}px`;
  });
  clearButton.addEventListener('click', () => {
    if (!state.messages.length) return;
    state.messages = [];
    renderLog();
    input.focus();
  });

  renderLog();
  input.focus();
  void ctx;
}
