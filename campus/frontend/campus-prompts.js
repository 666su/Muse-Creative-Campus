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
  const state = { list: [], dismissed: [], loading: false, lastError: '' };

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

  function waitingNote(prompt) {
    const approval = prompt.type === 'approval';
    if (prompt.actionState === 'in_flight') {
      return approval
        ? T('正在把授权操作送出，还未确认；请勿重复操作。', 'Sending the approval action; not confirmed yet. Do not repeat the action.')
        : T('正在把选择送出，还未确认；请勿重复操作。', 'Sending the choice; not confirmed yet. Do not repeat the action.');
    }
    if (prompt.confirmationState === 'unconfirmed') {
      if (prompt.actionDetail === 'source_lost' || prompt.actionDetail === 'window_disconnected' || prompt.actionDetail === 'window_closed' || prompt.actionDetail === 'page_unloading') {
        return approval
          ? T('授权操作已送出，但原 Muse 窗口已断开，当前页面没有可观测的成功证据，还未确认；请重新打开原窗口核对，请勿重复操作。', 'The approval action was sent, but the original Muse window disconnected. This page offers no observable success evidence, so it is not confirmed; reopen the original window and do not repeat the action.')
          : T('选择已送出，但原 Muse 窗口已断开，还未确认；请重新打开原窗口核对，请勿重复操作。', 'The choice was sent, but the original Muse window disconnected and it is not confirmed yet. Reopen the window to check; do not repeat the action.');
      }
      if (prompt.actionDetail === 'confirmation_timeout') {
        return approval
          ? T('授权操作已送出，超时后仍未获得确认，请到原 Muse 窗口核对；请勿重复操作。', 'The approval action was sent and is still not confirmed after the waiting window. Check the original Muse window; do not repeat the action.')
          : T('选择已送出，超时后仍未获得确认，请到原 Muse 窗口核对；请勿重复操作。', 'The choice was sent and is still not confirmed after the waiting window. Check the original Muse window; do not repeat the action.');
      }
      if (prompt.actionDetail === 'page_no_longer_pending_without_evidence' || prompt.actionDetail === 'page_reloaded_without_evidence') {
        return approval
          ? T('页面已不再列出该授权，但没有可观测的成功证据，仍未确认；请到原 Muse 窗口核对，请勿重复操作。', 'The page no longer lists this approval, but offers no observable success evidence. It is still unconfirmed; check the original Muse window and do not repeat the action.')
          : T('页面已不再把该项列为待选，但没有明确的已选/完成证据，仍未确认；请到原 Muse 窗口核对，请勿重复操作。', 'The page no longer lists this as pending, but gives no explicit selected/completed evidence. It is still unconfirmed; check the original Muse window and do not repeat the action.');
      }
      return approval
        ? T('授权操作已送出，但当前页面没有可观测的成功证据，还未确认；请到原 Muse 窗口核对，请勿重复操作。', 'The approval action was sent, but this page offers no observable success evidence and it is not confirmed. Check the original Muse window and do not repeat the action.')
        : T('选择已送出，但还未获得页面确认；请到原 Muse 窗口核对，请勿重复操作。', 'The choice was sent but is not confirmed by the page yet. Check the original Muse window; do not repeat the action.');
    }
    return approval
      ? T('授权操作已送出，还未确认；请到原 Muse 窗口核对，请勿重复操作。', 'The approval action was sent and is not confirmed yet. Check the original Muse window; do not repeat the action.')
      : T('选择已送出，还未确认；请到原 Muse 窗口核对，请勿重复操作。', 'The choice was sent and is not confirmed yet. Check the original Muse window; do not repeat the action.');
  }

  function summaryText(list) {
    const total = list.reduce((sum, item) => sum + (Array.isArray(item.prompts) ? item.prompts.length : 0), 0);
    if (!total) return T('当前没有待处理事项', 'No pending items');
    const waiting = list.reduce((sum, item) => sum + (Array.isArray(item.prompts)
      ? item.prompts.filter((prompt) => prompt?.actionState === 'clicked' || prompt?.actionState === 'in_flight').length
      : 0), 0);
    return waiting
      ? T(`有 ${total} 项待处理，其中 ${waiting} 项选择已送出或正在送出、还未确认`, `${total} pending, ${waiting} sent/in-flight without confirmation`)
      : T(`有 ${total} 项待处理`, `${total} pending`);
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
    const activeHtml = items.length ? items.map((item) => {
      const promptsHtml = item.prompts.map((prompt) => {
        const isApproval = prompt.type === 'approval';
        const locked = prompt.actionState === 'clicked' || prompt.actionState === 'in_flight';
        const actionNote = locked ? waitingNote(prompt) : '';
        const optionsHtml = (prompt.options || []).map((option, index) => {
          const unavailable = option?.available === false;
          return `<button type="button" class="option-btn" data-account="${esc(item.accountId)}" data-prompt="${esc(prompt.id)}" data-index="${index}"${locked || unavailable ? ' disabled' : ''}>${esc(option?.label)}${unavailable ? `<span class="option-unavailable">${T('（页面暂不可用）', ' (unavailable on page)')}</span>` : ''}</button>`;
        }).join('');
        let cancelHtml = '';
        if (!isApproval && locked) {
          cancelHtml = `<div class="cancel-note">${T(
            '当前操作已送出或正在处理，不能用本机收起掩盖或撤回；请到原 Muse 窗口核对。',
            'This action was sent or is in progress; it cannot be hidden locally or withdrawn. Check the original Muse window.',
          )}</div>`;
        } else if (!isApproval) {
          cancelHtml = `<div class="prompt-actions">
            <button type="button" class="dismiss-btn" data-account="${esc(item.accountId)}" data-prompt="${esc(prompt.id)}">${T('取消（仅收起本机卡片）', 'Cancel (hide local card only)')}</button>
          </div>
          <div class="cancel-hint">${T('仅从园区待处理列表收起，Muse 仍在等待；不会替你在 Muse 中取消或选择，可随时恢复。', 'Only hides this card from the campus pending list; Muse is still waiting. It does not cancel or choose in Muse, and you can restore it here.')}</div>`;
        }
        return `<div class="prompt" data-prompt-block="${esc(prompt.id)}">
          <div class="prompt-head">
            <span class="tag ${isApproval ? 'is-approval' : ''}">${isApproval ? T('等待你授权', 'Waiting for your approval') : T('等待你选择', 'Waiting for your choice')}</span>
            ${prompt.title ? `<span class="prompt-title">${esc(prompt.title)}</span>` : ''}
          </div>
          <div class="options">${optionsHtml}</div>
          ${cancelHtml}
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
    }).join('') : `<div class="empty">${T(
        '<strong>目前没有待处理的提示</strong>Muse 账号窗口里出现「选择」或「授权」请求时，会自动出现在这里，并在 3D 员工总景顶部提醒你。',
        '<strong>No pending prompts right now</strong>When a "choice" or "approval" request appears in a Muse account window, it will show up here automatically and alert you at the top of the 3D staff overview.',
      )}</div>`;

    const dismissedItems = Array.isArray(state.dismissed)
      ? state.dismissed.flatMap((item) => (item && Array.isArray(item.prompts)
        ? item.prompts.map((prompt) => ({ item, prompt }))
        : []))
      : [];
    const dismissedHtml = dismissedItems.length ? `<section class="dismissed-section">
      <div class="dismissed-head">
        <strong>${T('已从本机待处理列表收起', 'Hidden from the local pending list')}</strong>
        <span class="note">${T('仅影响本园区页面，Muse 页面没有被取消或作答，仍然可能在等待；可随时恢复。', 'This only affects the campus page. Muse was not cancelled or answered and may still be waiting; you can restore it here.')}</span>
      </div>
      ${dismissedItems.map(({ item, prompt }) => `<div class="dismissed-item">
        <div>
          <div class="account-name">${esc(item.alias || item.accountId)}</div>
          ${prompt.title ? `<div class="prompt-title">${esc(prompt.title)}</div>` : ''}
          <div class="account-meta">${prompt.stillPendingOnPage === false
            ? T('页面当前未显示该问题；恢复只会移除本机收起状态。', 'The page is not showing this item now; restore only removes the local hidden state.')
            : T('仅从园区列表收起，Muse 仍在等待。', 'Hidden only from the campus list; Muse is still waiting.')}</div>
        </div>
        <button type="button" class="restore-btn" data-account="${esc(item.accountId)}" data-prompt="${esc(prompt.id)}">${T('恢复显示', 'Restore')}</button>
      </div>`).join('')}
    </section>` : '';
    listEl.innerHTML = activeHtml + dismissedHtml;
  }

  async function refreshDismissed() {
    if (!desktop || typeof desktop.listDismissedPrompts !== 'function') return;
    try {
      const dismissed = await desktop.listDismissedPrompts();
      if (Array.isArray(dismissed)) state.dismissed = dismissed;
    } catch { /* keep the last known local-only list */ }
  }

  async function refresh() {
    if (!desktop || typeof desktop.listPrompts !== 'function') { render(); return; }
    if (state.loading) return;
    state.loading = true;
    try {
      const [list, dismissed] = await Promise.all([
        desktop.listPrompts(),
        typeof desktop.listDismissedPrompts === 'function' ? desktop.listDismissedPrompts() : Promise.resolve(state.dismissed),
      ]);
      state.list = Array.isArray(list) ? list : [];
      state.dismissed = Array.isArray(dismissed) ? dismissed : state.dismissed;
      state.lastError = '';
      setStatus(summaryText(state.list));
      render();
    } catch (error) {
      state.lastError = String(error?.message || error);
      setStatus(T(`读取失败：${state.lastError}`, `Read failed: ${state.lastError}`), true);
    } finally {
      state.loading = false;
    }
  }

  async function refreshFromPages() {
    if (!desktop || (typeof desktop.refreshPrompts !== 'function' && typeof desktop.listPrompts !== 'function')) {
      render();
      return;
    }
    if (state.loading) return;
    state.loading = true;
    try {
      let result = null;
      let list;
      if (typeof desktop.refreshPrompts === 'function') {
        result = await desktop.refreshPrompts();
        list = Array.isArray(result?.list) ? result.list : await desktop.listPrompts();
      } else {
        list = await desktop.listPrompts();
      }
      state.list = Array.isArray(list) ? list : [];
      if (Array.isArray(result?.dismissed)) state.dismissed = result.dismissed;
      else await refreshDismissed();
      state.lastError = '';
      if (result && result.ok === false) {
        setStatus(T(
          `已请求页面刷新，但有 ${Number(result.failed) || 1} 个 Muse 窗口无法核对；未确认事项已保留，请到原窗口核对。`,
          `Page refresh was requested, but ${Number(result.failed) || 1} Muse window(s) could not be checked. Unconfirmed items were kept; check the original window.`,
        ), true);
      } else {
        setStatus(summaryText(state.list));
      }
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
    if (target.classList.contains('dismiss-btn')) {
      const accountId = target.dataset.account;
      const promptId = target.dataset.prompt;
      const block = target.closest('.prompt');
      const resultEl = block?.querySelector('.result');
      const buttons = block ? [...block.querySelectorAll('button')] : [];
      if (typeof desktop?.dismissPromptLocal !== 'function') return;
      for (const button of buttons) button.disabled = true;
      if (resultEl) {
        resultEl.textContent = T('正在仅从本机列表收起…', 'Hiding the card from the local list only…');
        resultEl.classList.remove('is-error');
      }
      let result;
      try {
        result = await desktop.dismissPromptLocal({ accountId, promptId });
      } catch (error) {
        result = { ok: false, error: String(error?.message || error) };
      }
      if (result?.ok) {
        setStatus(T('已仅从本机列表收起；Muse 仍在等待，可随时恢复。', 'Hidden from the local list only; Muse is still waiting and you can restore it.'));
        await refresh();
      } else {
        if (resultEl) {
          resultEl.textContent = T(result?.error || '无法从本机列表收起。', result?.error || 'Could not hide this local card.');
          resultEl.classList.add('is-error');
        }
        if (result?.cannotWithdraw) setTimeout(() => { void refreshFromPages(); }, 300);
        else for (const button of buttons) button.disabled = false;
      }
      return;
    }
    if (target.classList.contains('restore-btn')) {
      const accountId = target.dataset.account;
      const promptId = target.dataset.prompt;
      if (typeof desktop?.restorePromptLocal !== 'function') return;
      target.disabled = true;
      let result;
      try {
        result = await desktop.restorePromptLocal({ accountId, promptId });
      } catch (error) {
        result = { ok: false, error: String(error?.message || error) };
      }
      if (result?.ok) {
        setStatus(T('已恢复显示；若 Muse 仍在等待，卡片会回到待处理列表。', 'Restored; if Muse is still waiting, the card returns to the pending list.'));
        await refreshFromPages();
      } else {
        setStatus(T(`无法恢复：${result?.error || '未知原因'}`, `Cannot restore: ${result?.error || 'unknown reason'}`), true);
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
      const buttons = block ? [...block.querySelectorAll('button')] : [];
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
            '选择已送出，还未确认；请到原 Muse 窗口核对，请勿重复操作。',
            'The choice was sent and is not confirmed yet. Check the original Muse window; do not repeat the action.',
          );
          resultEl.classList.remove('is-error');
        }
        setTimeout(() => { void refreshFromPages(); }, 700);
      } else if (result?.pendingConfirmation) {
        if (resultEl) {
          resultEl.textContent = T(
            `点击可能已送出，还未确认：${result.error || '请到原 Muse 窗口核对'}；请勿重复操作。`,
            `The click may have been sent and is not confirmed yet: ${result.error || 'check the original Muse window'}. Do not repeat the action.`,
          );
          resultEl.classList.remove('is-error');
        }
        setTimeout(() => { void refreshFromPages(); }, 700);
      } else {
        if (resultEl) {
          resultEl.textContent = T(`发送失败：${result?.error || '未知原因'}`, `Send failed: ${result?.error || 'unknown reason'}`);
          resultEl.classList.add('is-error');
        }
        for (const button of buttons) button.disabled = false;
      }
    }
  });

  refreshBtn.addEventListener('click', () => { void refreshFromPages(); });
  if (desktop && typeof desktop.onPromptsChanged === 'function') {
    desktop.onPromptsChanged((list) => {
      state.list = Array.isArray(list) ? list : [];
      setStatus(summaryText(state.list));
      render();
      void refreshDismissed().then(() => { render(); });
    });
  }
  window.addEventListener('focus', () => { void refreshFromPages(); });
  setInterval(() => { void refresh(); }, 4000);
  void refreshFromPages();
})();
