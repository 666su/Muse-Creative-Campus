// Account manager UI (Electron renderer, context-isolated; all actions go
// through window.campusAccounts -> IPC -> main process).
(function () {
  const api = window.campusAccounts;
  const listEl = document.getElementById('list');
  const toastEl = document.getElementById('toast');
  const aliasInput = document.getElementById('new-alias');
  const addBtn = document.getElementById('add-account');
  const openCampusBtn = document.getElementById('open-campus');
  let state = { accounts: [], editingId: null };

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  let toastTimer = null;
  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
  }

  async function refresh() {
    state.accounts = (await api.list()).accounts || [];
    render();
  }

  function render() {
    if (!state.accounts.length) {
      listEl.innerHTML = '<div class="empty">还没有 Muse 账号。<br />在上方输入名称并点「新增并登录 Muse」，会打开 muse.ai 登录窗口。</div>';
      return;
    }
    listEl.innerHTML = state.accounts.map((account) => {
      const editing = state.editingId === account.id;
      return `<section class="card" data-id="${esc(account.id)}">
        <div class="head">
          <span class="alias">${esc(account.alias)}</span>
          <span class="meta">Muse · 独立 Chromium 会话</span>
        </div>
        <div class="uuid-row">
          <span class="meta">账号 UUID</span>
          <code>${esc(account.id)}</code>
          <button type="button" data-copy="${esc(account.id)}">复制 UUID</button>
        </div>
        ${editing
          ? `<div class="rename-row">
              <input type="text" maxlength="60" data-rename-input="${esc(account.id)}" value="${esc(account.alias)}" />
              <button type="button" class="primary" data-rename-save="${esc(account.id)}">保存</button>
              <button type="button" data-rename-cancel>取消</button>
            </div>`
          : `<div class="actions">
              <button type="button" class="primary" data-open="${esc(account.id)}">打开云端对话页</button>
              <button type="button" data-rename="${esc(account.id)}">重命名</button>
              <button type="button" class="danger" data-remove="${esc(account.id)}">删除</button>
            </div>`}
      </section>`;
    }).join('');
    if (state.editingId) {
      const input = listEl.querySelector(`[data-rename-input="${CSS.escape(state.editingId)}"]`);
      if (input) { input.focus(); input.select(); }
    }
  }

  addBtn.addEventListener('click', async () => {
    const alias = aliasInput.value.trim();
    addBtn.disabled = true;
    try {
      const account = await api.add(alias);
      aliasInput.value = '';
      state.accounts = (await api.list()).accounts || [];
      render();
      toast(`已新增账号「${account.alias}」，请在打开的窗口登录 Muse`);
    } catch (error) {
      toast(`新增失败：${error?.message || error}`);
    } finally {
      addBtn.disabled = false;
    }
  });
  aliasInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') addBtn.click();
  });

  openCampusBtn.addEventListener('click', () => api.openCampus());

  listEl.addEventListener('click', async (event) => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.dataset.copy) {
      try {
        await navigator.clipboard.writeText(target.dataset.copy);
        toast('已复制账号 UUID');
      } catch {
        toast('复制失败，请手动选择文本复制');
      }
      return;
    }
    if (target.dataset.open) {
      const result = await api.open(target.dataset.open);
      if (!result?.ok) toast('无法打开该账号窗口');
      return;
    }
    if (target.dataset.rename) {
      state.editingId = target.dataset.rename;
      render();
      return;
    }
    if (target.dataset.renameCancel !== undefined) {
      state.editingId = null;
      render();
      return;
    }
    if (target.dataset.renameSave) {
      const id = target.dataset.renameSave;
      const input = listEl.querySelector(`[data-rename-input="${CSS.escape(id)}"]`);
      const alias = input ? input.value.trim() : '';
      if (!alias) { toast('名称不能为空'); return; }
      try {
        await api.rename(id, alias);
        state.editingId = null;
        await refresh();
        toast('已重命名');
      } catch (error) {
        toast(`重命名失败：${error?.message || error}`);
      }
      return;
    }
    if (target.dataset.remove) {
      const result = await api.remove(target.dataset.remove);
      if (result?.ok) {
        await refresh();
        toast('已删除账号及其本机会话数据');
      }
    }
  });

  listEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.matches('[data-rename-input]')) {
      const id = event.target.dataset.renameInput;
      const save = listEl.querySelector(`[data-rename-save="${CSS.escape(id)}"]`);
      if (save) save.click();
    }
    if (event.key === 'Escape' && event.target.matches('[data-rename-input]')) {
      state.editingId = null;
      render();
    }
  });

  api.onChanged(() => { void refresh(); });
  void refresh();
})();
