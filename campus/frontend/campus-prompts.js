// Dedicated page: pending Muse prompts (choices / approvals) per account,
// fed by the Electron desktop bridge in preload-campus.cjs.
(function () {
  const STATIC_I18N = {
    title: 'Pending Choices & Approvals · Muse Creative Campus',
    backOverview: '← Back to 3D Staff Overview',
    pageTitle: 'Pending Choices & Approvals',
    statusLoading: 'Loading…',
    refresh: 'Refresh',
    note: 'This page collects the "choices" and "approvals" waiting for you in each Muse account window: clicking an option sends your choice back to the matching Muse page; you can also click "Open this staff window" to handle it directly in Muse.',
    emptyLoading: 'Loading pending prompts…',
  };
  const T = (zh, en) => (
    window.CampusUi && typeof window.CampusUi.t === 'function' ? window.CampusUi.t(zh, en) : zh
  );
  if (window.CampusUi && typeof window.CampusUi.applyStaticI18n === 'function') {
    window.CampusUi.applyStaticI18n(STATIC_I18N);
  }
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
    try { return new Date(ms).toLocaleTimeString(T('zh-CN', 'en-US'), { hour12: false }); } catch { return ''; }
  }

  function setStatus(text, isError = false) {
    statusEl.textContent = text;
    statusEl.style.color = isError ? 'var(--danger)' : '';
  }

  function render() {
    const items = state.list.filter((item) => item && Array.isArray(item.prompts) && item.prompts.length);
    if (!desktop || typeof desktop.listPrompts !== 'function') {
      listEl.innerHTML = `<div class="error-box">${T(
        '本页需要在 Muse Creative Campus 桌面端中打开：桌面端能把你的选择送回对应 Muse 账号窗口。普通浏览器里只能查看，不能发送选择。',
        'This page must be opened in the Muse Creative Campus desktop app: the desktop app can send your choice back to the matching Muse account window. In a normal browser you can only view it, not send choices.',
      )}</div>`;
      return;
    }
    if (!items.length) {
      listEl.innerHTML = `<div class="empty">${T(
        '<strong>目前没有待处理的提示</strong>Muse 账号窗口里出现「选择」或「授权」请求时，会自动出现在这里，并在 3D 员工总景顶部提醒你。',
        '<strong>No pending prompts right now</strong>When a "choice" or "approval" request appears in a Muse account window, it will show up here automatically and alert you at the top of the 3D staff overview.',
      )}</div>`;
      return;
    }
    listEl.innerHTML = items.map((item) => {
      const promptsHtml = item.prompts.map((prompt) => {
        const isApproval = prompt.type === 'approval';
        const locked = prompt.actionState === 'clicked' || prompt.actionState === 'in_flight';
        const actionNote = prompt.actionState === 'clicked'
          ? T(`已点击「${prompt.actionLabel || '所选项'}」，等待 Muse 页面确认…`, `Clicked "${prompt.actionLabel || 'the option'}"; waiting for Muse page confirmation…`)
          : (prompt.actionState === 'in_flight'
            ? T('正在处理并等待 Muse 页面确认…', 'Processing; waiting for Muse page confirmation…')
            : '');
        const optionsHtml = (prompt.options || []).map((option, index) => (
          `<button type="button" class="option-btn" data-account="${esc(item.accountId)}" data-prompt="${esc(prompt.id)}" data-index="${index}"${locked ? ' disabled' : ''}>${esc(option.label)}</button>`
        )).join('');
        return `<div class="prompt" data-prompt-block="${esc(prompt.id)}">
          <div class="prompt-head">
            <span class="tag ${isApproval ? 'is-approval' : ''}">${isApproval ? T('等待你授权', 'Waiting for your approval') : T('等待你选择', 'Waiting for your choice')}</span>
            ${prompt.title ? `<span class="prompt-title">${esc(prompt.title)}</span>` : ''}
          </div>
          <div class="options">${optionsHtml}</div>
          <div class="result" data-result="${esc(item.accountId)}|${esc(prompt.id)}" role="status">${actionNote ? esc(actionNote) : ''}</div>
        </div>`;
      }).join('');
      return `<section class="account-card" data-account-card="${esc(item.accountId)}">
        <div class="account-head">
          <div>
            <div class="account-name">${esc(item.alias || item.accountId)}</div>
            <div class="account-meta">${item.windowOpen === false ? T('Muse 窗口未打开', 'Muse window is not open') : T('Muse 窗口已打开', 'Muse window is open')}${item.updatedAt ? ` · ${T('更新于', 'Updated')} ${esc(timeLabel(item.updatedAt))}` : ''} · ${item.prompts.length} ${T('项待处理', 'pending')}</div>
          </div>
          <button type="button" class="open-btn" data-open-account="${esc(item.accountId)}">${T('打开该员工窗口', 'Open this staff window')}</button>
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
      setStatus(total ? T(`有 ${total} 项待处理`, `${total} pending`) : T('全部已处理', 'All processed'));
      render();
    } catch (error) {
      state.lastError = String(error?.message || error);
      setStatus(T(`读取失败：${state.lastError}`, `Read failed: ${state.lastError}`), true);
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
        if (result?.ok === false) {
          setStatus(T(`无法打开窗口：${result.error || '未知原因'}`, `Cannot open window: ${result.error || 'unknown reason'}`), true);
        }
      } catch (error) {
        setStatus(T(`无法打开窗口：${error?.message || error}`, `Cannot open window: ${error?.message || error}`), true);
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
      if (resultEl) { resultEl.textContent = T('正在把你的选择送回 Muse…', 'Sending your choice back to Muse…'); resultEl.classList.remove('is-error'); }
      let result;
      try {
        result = await desktop.choosePrompt({ accountId, promptId, optionIndex });
      } catch (error) {
        result = { ok: false, error: String(error?.message || error) };
      }
      if (result?.ok) {
        if (resultEl) {
          resultEl.textContent = T(
            '已点击所选项，等待 Muse 页面确认…请勿重复点击。',
            'Clicked the option; waiting for Muse page confirmation… Do not click again.',
          );
          resultEl.classList.remove('is-error');
        }
        setTimeout(() => { void refresh(); }, 700);
      } else if (result?.pendingConfirmation) {
        if (resultEl) {
          resultEl.textContent = T(
            `已点击或正在处理：${result.error || '请等待 Muse 页面确认'}`,
            `Clicked or processing: ${result.error || 'wait for Muse page confirmation'}`,
          );
          resultEl.classList.remove('is-error');
        }
        setTimeout(() => { void refresh(); }, 700);
      } else {
        if (resultEl) {
          resultEl.textContent = T(`发送失败：${result?.error || '未知原因'}`, `Send failed: ${result?.error || 'unknown reason'}`);
          resultEl.classList.add('is-error');
        }
        for (const button of buttons) button.disabled = false;
      }
    }
  });

  refreshBtn.addEventListener('click', () => { void refresh(); });
  if (desktop && typeof desktop.onPromptsChanged === 'function') {
    desktop.onPromptsChanged((list) => {
      state.list = Array.isArray(list) ? list : [];
      const total = state.list.reduce((sum, item) => sum + (Array.isArray(item.prompts) ? item.prompts.length : 0), 0);
      setStatus(total ? T(`有 ${total} 项待处理`, `${total} pending`) : T('全部已处理', 'All processed'));
      render();
    });
  }
  window.addEventListener('focus', () => { void refresh(); });
  setInterval(() => { void refresh(); }, 4000);
  void refresh();
})();
