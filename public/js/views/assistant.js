import { api } from '../api.js';
import { esc, toast } from '../util.js';

export async function renderAssistant(view, ctx) {
  let status = { enabled: false, model: null };
  try {
    status = await api('/api/assistant/status');
  } catch {
    // 状态获取失败不影响使用内置查询
  }

  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">台账助手</h1>
        <p class="page-sub">
          按项目、日期与状态查询发票、查询待到账、解释疑似重复、给出归类建议。
          金额由后端汇总；归类建议需你确认后才会写入。
        </p>
      </div>
      <span class="badge ${status.enabled ? 'badge-confirmed' : 'badge-muted'}">
        ${status.enabled ? `模型：${esc(status.model ?? '已启用')}` : '内置查询（未启用模型）'}
      </span>
    </div>

    <div class="panel">
      <div class="panel-body">
        <div id="assistant-log" style="display:flex;flex-direction:column;gap:12px;margin-bottom:14px"></div>
        <div style="display:flex;gap:8px">
          <input class="input" id="assistant-input" placeholder="例如：现在有哪些待到账？餐饮报销项目 2025-03 的发票？给 25312000000012345678 建议归类" />
          <button class="btn btn-primary" id="assistant-send">发送</button>
        </div>
        <p class="small muted" style="margin-top:8px">
          ${status.enabled
            ? '已启用外部模型：只发送本次问题与工具查询所需的结构化字段，不发送 PDF / OCR 全文。'
            : '未启用模型时，助手使用内置规则完成同样的受权限约束查询。'}
        </p>
      </div>
    </div>
  `;

  const log = view.querySelector('#assistant-log');
  const input = view.querySelector('#assistant-input');

  function addBubble(kind, html) {
    const bubble = document.createElement('div');
    bubble.className = `banner ${kind === 'user' ? 'banner-info' : kind === 'error' ? 'banner-error' : 'banner-warn'}`;
    bubble.style.marginBottom = '0';
    bubble.innerHTML = `<div style="width:100%">${html}</div>`;
    log.appendChild(bubble);
  }

  function renderReply(reply, question) {
    addBubble('user', `<strong>你</strong><div>${esc(question)}</div>`);
    const links = (reply.links ?? [])
      .map((link) => `<a href="${esc(link.url.replace(/^https?:\/\/[^/]+/, ''))}">${esc(link.label)}</a>`)
      .join(' · ');
    const warnings = (reply.warnings ?? []).length
      ? `<div class="small muted" style="margin-top:6px">提示：${esc(reply.warnings.join('；'))}</div>`
      : '';
    const linksHtml = links ? `<div class="small" style="margin-top:8px">相关：${links}</div>` : '';

    let suggestionsHtml = '';
    if (reply.suggestions?.length) {
      suggestionsHtml = `<div style="margin-top:10px">${reply.suggestions
        .map(
          (suggestion, index) => `
          <div class="kv" style="margin-bottom:6px">
            <div class="v" style="font-size:14px">建议 ${index + 1}：${esc(suggestion.name)}</div>
            <div class="small muted">依据：${esc(suggestion.reasons.join('、') || '票面信息匹配')}</div>
            <button class="btn btn-sm btn-accent confirm-suggestion"
              data-project="${esc(suggestion.projectId)}">确认归入该项目</button>
          </div>`,
        )
        .join('')}</div>`;
    }

    addBubble(
      'assistant',
      `<strong>助手</strong><div style="margin-top:4px;white-space:pre-wrap">${esc(reply.answer)}</div>${linksHtml}${suggestionsHtml}${warnings}`,
    );

    log.querySelectorAll('.confirm-suggestion').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          const invoiceId = reply.links?.find((link) => link.type === 'invoice')?.id;
          if (!invoiceId) throw new Error('缺少发票链接，无法归类');
          await api('/api/invoices/bulk/project', {
            method: 'POST',
            body: { invoiceIds: [invoiceId], projectId: button.dataset.project },
          });
          toast('已归入项目');
          button.disabled = true;
          button.textContent = '已归入';
        } catch (error) {
          toast(error.message, 'error');
        }
      });
    });
    log.scrollIntoView({ block: 'end' });
  }

  async function send() {
    const question = input.value.trim();
    if (!question) return;
    input.value = '';
    const button = view.querySelector('#assistant-send');
    button.disabled = true;
    try {
      const reply = await api('/api/assistant/chat', { method: 'POST', body: { message: question } });
      renderReply(reply, question);
    } catch (error) {
      addBubble('error', `<strong>出错了</strong><div>${esc(error.message)}</div>`);
    } finally {
      button.disabled = false;
      input.focus();
    }
  }

  view.querySelector('#assistant-send').addEventListener('click', send);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  });
  input.focus();
  void ctx;
}
