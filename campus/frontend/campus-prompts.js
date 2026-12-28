// Dedicated page: pending Muse prompts (choices / approvals) per account,
// fed by the Electron desktop bridge in preload-campus.cjs.
(function () {
  const desktop = window.campusDesktop;
  const listEl = document.getElementById('list');
  const statusEl = document.getElementById('status');
  const refreshBtn = document.getElementById('refresh');
  const state = { list: [], loading: false, lastError: '' };

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function timeLabel(ms) {
    if (!Number.isFinite(ms)) return '';
    try { return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false }); } catch { return ''; }
  }

  function setStatus(text, isError = false) {
    statusEl.textContent = text;
    statusEl.style.color = isError ? '#ffb8a6' : '';
  }

  function render() {
    const items = state.list.filter((item) => item && Array.isArray(item.prompts) && item.prompts.length);
    if (!desktop || typeof desktop.listPrompts !== 'function') {
      listEl.innerHTML = '<div class="error-box">本页需要在 Muse Creative Campus 桌面端中打开：桌面端能把你的选择送回对应 Muse 账号窗口。普通浏览器里只能查看，不能发送选择。</div>';
      return;
    }
    if (!items.length) {
      listEl.innerHTML = '<div class="empty"><strong>目前没有待处理的提示</strong>Muse 账号窗口里出现「选择」或「授权」请求时，会自动出现在这里，并在 3D 员工总景顶部提醒你。</div>';
      return;
    }
    listEl.innerHTML = items.map((item) => {
      const promptsHtml = item.prompts.map((prompt) => {
        const isApproval = prompt.type === 'approval';
        const optionsHtml = (prompt.options || []).map((option, index) => (
          `<button type="button" class="option-btn" data-account="${esc(item.accountId)}" data-prompt="${esc(prompt.id)}" data-index="${index}">${esc(option.label)}</button>`
        )).join('');
        return `<div class="prompt" data-prompt-block="${esc(prompt.id)}">
          <div class="prompt-head">
            <span class="tag ${isApproval ? 'is-approval' : ''}">${isApproval ? '等待你授权' : '等待你选择'}</span>
            ${prompt.title ? `<span class="prompt-title">${esc(prompt.title)}</span>` : ''}
          </div>
          <div class="options">${optionsHtml}</div>
          <div class="result" data-result="${esc(item.accountId)}|${esc(prompt.id)}" role="status"></div>
        </div>`;
      }).join('');
      return `<section class="account-card" data-account-card="${esc(item.accountId)}">
        <div class="account-head">
          <div>
            <div class="account-name">${esc(item.alias || item.accountId)}</div>
            <div class="account-meta">${item.windowOpen === false ? 'Muse 窗口未打开' : 'Muse 窗口已打开'}${item.updatedAt ? ` · 更新于 ${esc(timeLabel(item.updatedAt))}` : ''} · ${item.prompts.length} 项待处理</div>
          </div>
          <button type="button" class="open-btn" data-open-account="${esc(item.accountId)}">打开该员工窗口</button>
        </div>
        ${promptsHtml}
      </section>`;
    }).join('');
  }

  async function refresh() {
    if (!desktop || typeof desktop.listPrompts !== 'function') { render(); return; }
    if (state.loading) return;
    state.loading = true;
    try {
      const list = await desktop.listPrompts();
      state.list = Array.isArray(list) ? list : [];
      state.lastError = '';
      const total = state.list.reduce((sum, item) => sum + (Array.isArray(item.prompts) ? item.prompts.length : 0), 0);
      setStatus(total ? `有 ${total} 项待处理` : '全部已处理');
      render();
    } catch (error) {
      state.lastError = String(error?.message || error);
      setStatus(`读取失败：${state.lastError}`, true);
    } finally {
      state.loading = false;
    }
  }

  listEl.addEventListener('click', async (event) => {
    const target = event.target.closest?.('button');
    if (!target) return;
    if (target.dataset.openAccount) {
      if (typeof desktop?.focusPromptAccount !== 'function') return;
      target.disabled = true;
      try {
        const result = await desktop.focusPromptAccount(target.dataset.openAccount);
        if (result?.ok === false) setStatus(`无法打开窗口：${result.error || '未知原因'}`, true);
      } catch (error) {
        setStatus(`无法打开窗口：${error?.message || error}`, true);
      } finally {
        target.disabled = false;
      }
      return;
    }
    if (target.classList.contains('option-btn')) {
      const accountId = target.dataset.account;
      const promptId = target.dataset.prompt;
      const optionIndex = Number(target.dataset.index);
      const block = target.closest('.prompt');
      const resultEl = block?.querySelector('.result');
      const buttons = block ? [...block.querySelectorAll('.option-btn')] : [];
      for (const button of buttons) button.disabled = true;
      if (resultEl) { resultEl.textContent = '正在把你的选择送回 Muse…'; resultEl.classList.remove('is-error'); }
      let result;
      try {
        result = await desktop.choosePrompt({ accountId, promptId, optionIndex });
      } catch (error) {
        result = { ok: false, error: String(error?.message || error) };
      }
      if (result?.ok) {
        if (resultEl) resultEl.textContent = '已发送你的选择。';
        setTimeout(() => { void refresh(); }, 700);
      } else {
        if (resultEl) { resultEl.textContent = `发送失败：${result?.error || '未知原因'}`; resultEl.classList.add('is-error'); }
        for (const button of buttons) button.disabled = false;
      }
    }
  });

  refreshBtn.addEventListener('click', () => { void refresh(); });
  if (desktop && typeof desktop.onPromptsChanged === 'function') {
    desktop.onPromptsChanged((list) => {
      state.list = Array.isArray(list) ? list : [];
      const total = state.list.reduce((sum, item) => sum + (Array.isArray(item.prompts) ? item.prompts.length : 0), 0);
      setStatus(total ? `有 ${total} 项待处理` : '全部已处理');
      render();
    });
  }
  window.addEventListener('focus', () => { void refresh(); });
  setInterval(() => { void refresh(); }, 4000);
  void refresh();
})();
