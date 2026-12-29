// Settings window (minimal, read-only info + data/campus helpers).
(function () {
  const api = window.campusSettings;
  const ui = window.CampusUi || {
    isEnglish: false,
    t: (zh) => zh,
    applyStaticI18n() {},
  };
  const T = (zh, en) => ui.t(zh, en);
  const $ = (id) => document.getElementById(id);
  let info = null;
  let taskApprovalState = { pending: [], rules: [], report: [] };
  let taskApprovalLoading = false;
  let updateState = null;
  let updateBusy = false;
  let telegramState = null;
  let telegramBusy = false;
  let telegramProxyDirty = false;
  let groupAccounts = [];
  let groupSelected = new Set();
  let groupQuery = '';
  const updateView = window.CampusUpdateView || null;

  const STATIC_EN = {
    title: 'Settings · Muse Creative Campus',
    heading: 'Settings',
    cardUi: 'Language & Appearance',
    languageLabel: 'Interface language',
    themeLabel: 'Theme',
    themeDark: 'Night',
    themeLight: 'Day',
    uiNote: 'Language and theme apply immediately to the campus main window, the account manager and this settings window, and are kept for the next launch.',
    cardApp: 'Application & Runtime',
    versionLabel: 'Version',
    kernelLabel: 'Runtime',
    accountsLabel: 'Accounts',
    cardUpdate: 'Application Updates',
    updateCurrentLabel: 'Current version',
    updateStatusLabel: 'Status',
    updateAvailableLabel: 'Available version',
    updateProgressLabel: 'Download progress',
    updateNotesLabel: 'Release notes',
    updateCheck: 'Check for Updates',
    updateNote: 'Only the Windows NSIS install is supported. Updates are never checked, downloaded or installed automatically; click each step manually, confirm the verification result after download, then click "Restart and Install". Portable, unpacked and development builds do not support in-app updates. The current release is unsigned, so publisher identity is not verified; integrity relies on the SHA-512 in the HTTPS release manifest and trust in the GitHub Release channel. Signed builds keep electron-updater\'s default signature verification.',
    cardCampus: 'Campus',
    campusUrlLabel: 'Campus URL',
    openBrowser: 'Open in Browser',
    copyUrl: 'Copy URL',
    campusNote: 'The desktop main window loads this address (3D campus); the local campus service starts automatically with the desktop app.',
    cardAutoApprove: 'Muse Web Auto-Approval',
    autoApproveLabel: 'Automatically approve permission requests in Muse web pages (Allow once / Allow / Approve)',
    backgroundAutoApproveLabel: 'Background auto-approval (keep hidden Muse windows; can approve qualifying public video/ZIP deliveries; uses more memory)',
    autoApproveNote: 'When enabled, every Muse account window automatically clicks the "Allow once / Allow" style buttons that appear on the page. It applies immediately to open account windows and is inherited by new ones. Make sure scheduled tasks in the account are allowed to be auto-approved (including sharing information, uploading files and reading web pages). With background auto-approval also enabled, hidden background windows open the two-step "A task needs review / Needs review" delivery cards and auto-approve only public video/ZIP deliveries that match the scheduled task named in the upload question, contain exactly one supported file (MP4/MOV/WEBM/MKV/M4V or ZIP), use the visibility "Anyone with the link can access this file", and have a verifiable expiry greater than 0 and no more than 48 hours. Finance, password, login, permissions, account and deletion requests, unknown or mixed files, ambiguous scope and mismatched tasks only expand the card and stay for your review. Visible windows keep the stricter per-account + scheduled-task ZIP rules below.',
    cardDownload: 'Download location',
    downloadDirLabel: 'Default download folder',
    chooseDownloadDir: 'Choose folder',
    openDownloadDir: 'Open download folder',
    downloadNote: 'All Muse account windows save downloads to this folder. Existing files get a numbered name instead of being overwritten. Completed files are checked for size and basic MP4/ZIP signatures; invalid files are removed.',
    cardGroup: 'Group Muse cloud chat',
    groupSearchPlaceholder: 'Search account names',
    groupSearchAria: 'Search account names',
    groupSelectVisible: 'Select all shown',
    groupClear: 'Clear',
    groupMessagePlaceholder: 'Enter the message to submit to the selected accounts',
    sendGroup: 'Attempt send to selected accounts',
    groupNote: 'Search by name and select multiple accounts, then submit the same message to their Muse cloud chats at once. Account windows can open in the background. Only correlatable page evidence counts as confirmed; typing and submitting alone is recorded as attempted (awaiting confirmation), never shown as sent, and is not retried automatically. Verify it in the corresponding Muse chat.',
    cardTelegram: 'Telegram Pending-Item Push',
    telegramNote: 'When a Muse account window shows a "waiting for your choice" or "waiting for your approval" item, send a Telegram bot reminder. The desktop app must stay running with the matching account window open. Only numeric private-chat Chat IDs receive real option buttons; groups and channels receive notification text without buttons. A tap must wait for confirmation from the Muse page, and the message is updated and its buttons removed only after the item disappears from that page. If the same bot has a webhook or another poller, getUpdates reports a conflict and button callbacks are unavailable. The Bot Token and proxy credentials are encrypted with the OS secure storage; the settings file stores only the proxy endpoint without username or password.',
    telegramEnabledLabel: 'Enable Telegram pending-item push',
    telegramTokenLabel: 'Bot Token',
    telegramTokenPlaceholder: 'Leave blank to keep the saved Token',
    telegramChatIdsLabel: 'Chat ID',
    telegramApiBaseLabel: 'API base',
    telegramProxyLabel: 'HTTP proxy',
    telegramPreviewLabel: 'Include the item title in the push (private chats also include real option buttons)',
    telegramSave: 'Save push settings',
    telegramTest: 'Send test message',
    cardTaskApproval: 'Task Delivery Auto-Approval (public ZIP link · up to 48 hours)',
    taskApprovalNote: 'Auto-approval requires all of: the current Muse account is bound, the scheduled task name was remembered by you, the card is verified as a ZIP file delivery, the visibility is "Anyone with the link can access this file", and the expiry is no more than 48 hours. Finance, account permissions, unknown files and unmatched tasks are never auto-approved. Only necessary metadata such as task name, file type, visibility and expiry is recorded; file content, file names, credentials and public links are not.',
    pendingLabel: 'To review',
    rulesLabel: 'Remembered rules',
    reportLabel: 'Recent log',
    cardData: 'Data',
    dataDirLabel: 'Data folder',
    openData: 'Open Data Folder',
    dataNote: 'The account list lives in accounts.json in the data folder; each Muse account keeps its login state in an isolated Chromium session partition; the campus seeds 100 synthetic demo members on first run.',
  };
  ui.applyStaticI18n(STATIC_EN);

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function formatTime(ms) {
    if (!Number.isFinite(Number(ms))) return '—';
    try {
      return new Date(Number(ms)).toLocaleString(ui.isEnglish ? 'en-US' : 'zh-CN', { hour12: false });
    } catch {
      return '—';
    }
  }

  function renderTelegramStatus(state) {
    const statusEl = $('telegram-status');
    if (!statusEl) return;
    if (!state || typeof state !== 'object') {
      statusEl.textContent = '—';
      return;
    }
    if (state.proxyMigrationPending) {
      statusEl.textContent = state.proxyMigrationError
        || T('Telegram 代理凭据尚未迁移到系统安全存储。', 'Telegram proxy credentials have not been migrated to secure storage yet.');
      return;
    }
    if (state.lastError) {
      statusEl.textContent = T(
        `最近推送失败：${state.lastError}`,
        `Last push failed: ${state.lastError}`,
      );
      return;
    }
    if (state.pollError) {
      statusEl.textContent = T(
        `按钮接收异常：${state.pollError}`,
        `Button receiving error: ${state.pollError}`,
      );
      return;
    }
    if (state.enabled && state.buttonBaseSecure === false) {
      statusEl.textContent = T(
        '按钮回传已禁用：Telegram API 地址需使用 HTTPS，或本机回环 HTTP 调试端点；仍会发送文字通知。',
        'Button callbacks disabled: use HTTPS or a loopback HTTP debug endpoint for the Telegram API base. Text notifications still work.',
      );
      return;
    }
    if (state.lastSentAt) {
      statusEl.textContent = T(
        `最近推送成功：${formatTime(state.lastSentAt)}`,
        `Last push sent: ${formatTime(state.lastSentAt)}`,
      );
      return;
    }
    if (state.enabled && state.configured) {
      statusEl.textContent = T(
        '已启用，等待待处理事项。',
        'Enabled; waiting for pending items.',
      );
    } else if (state.enabled) {
      statusEl.textContent = T(
        '已启用，但 Token 或 Chat ID 尚未配置完整。',
        'Enabled, but Token or Chat ID is incomplete.',
      );
    } else {
      statusEl.textContent = T('未启用。', 'Not enabled.');
    }
  }

  function fillTelegramForm(state) {
    if (!state) return;
    const enabled = $('telegram-enabled');
    const token = $('telegram-token');
    const chatIds = $('telegram-chat-ids');
    const apiBase = $('telegram-api-base');
    const proxy = $('telegram-proxy');
    const preview = $('telegram-preview');
    if (enabled) enabled.checked = state.enabled === true;
    if (chatIds) chatIds.value = state.chatIds || '';
    if (apiBase) apiBase.value = state.apiBase || '';
    if (proxy) proxy.value = state.proxyUrl || '';
    telegramProxyDirty = false;
    if (preview) preview.checked = state.includePreview !== false;
    if (token) {
      token.value = '';
      token.placeholder = state.hasToken
        ? T('已保存（留空不修改）', 'Saved (leave blank to keep)')
        : '123456:ABC...';
    }
    renderTelegramProxyAuth(state);
    renderTelegramStatus(state);
  }

  function renderTelegramProxyAuth(state) {
    const note = $('telegram-proxy-auth-note');
    const proxy = $('telegram-proxy');
    if (note) {
      if (state?.proxyMigrationPending) {
        note.hidden = false;
        note.textContent = state.proxyMigrationError
          || T('Telegram 代理凭据尚未迁移到系统安全存储。', 'Telegram proxy credentials have not been migrated to secure storage yet.');
      } else if (state?.proxyAuthSet) {
        note.hidden = false;
        note.textContent = T(
          '已保存代理认证（用户名/密码已加密）；此处只显示不含认证信息的代理端点。修改端点或清空代理地址会清除旧认证，需重新填写完整代理地址。',
          'Proxy credentials are saved encrypted; only the endpoint without credentials is shown here. Changing the endpoint or clearing the proxy clears the old credentials, so re-enter the full proxy URL.',
        );
      } else if (state?.proxyUrl) {
        note.hidden = false;
        note.textContent = T('当前代理未保存认证信息。', 'No proxy credentials are saved for the current proxy.');
      } else {
        note.hidden = true;
        note.textContent = '';
      }
    }
    if (proxy) {
      proxy.placeholder = state?.proxyAuthSet
        ? T('已保存代理认证；留空不改动，修改端点需重填完整地址', 'Credentials saved; leave unchanged or re-enter full URL when changing endpoint')
        : 'http://127.0.0.1:7890';
    }
  }

  function readTelegramDraft() {
    const draft = {
      enabled: $('telegram-enabled')?.checked === true,
      botToken: $('telegram-token')?.value || '',
      chatIds: $('telegram-chat-ids')?.value || '',
      apiBase: $('telegram-api-base')?.value || '',
      includePreview: $('telegram-preview')?.checked !== false,
    };
    if (telegramProxyDirty) draft.proxyUrl = $('telegram-proxy')?.value || '';
    return draft;
  }

  async function loadTelegram() {
    if (!api || typeof api.getTelegramState !== 'function') return;
    try {
      const result = await api.getTelegramState();
      if (result?.ok) {
        telegramState = result.state;
        fillTelegramForm(result.state);
      } else {
        renderTelegramStatus({ lastError: result?.error || T('读取失败', 'Read failed') });
      }
    } catch (error) {
      renderTelegramStatus({ lastError: String(error?.message || error) });
    }
  }

  async function refreshTelegramStatus() {
    if (!api || typeof api.getTelegramState !== 'function') return;
    try {
      const result = await api.getTelegramState();
      if (result?.ok) {
        telegramState = result.state;
        renderTelegramStatus(result.state);
        renderTelegramProxyAuth(result.state);
        const token = $('telegram-token');
        if (token) {
          token.placeholder = result.state.hasToken
            ? T('已保存（留空不修改）', 'Saved (leave blank to keep)')
            : '123456:ABC...';
        }
      }
    } catch { /* ignore transient refresh errors */ }
  }

  const REASON_LABELS = {
    rule_not_authorized: T('规则未授权（等待你核对）', 'Rule not authorized (waiting for your review)'),
    sensitive_request: T('敏感请求（财务/账号/权限等），已阻止自动批准', 'Sensitive request (finance / account / permissions, etc.); auto-approval blocked'),
    file_not_zip: T('文件不是 ZIP', 'File is not a ZIP'),
    multiple_files: T('包含多个文件', 'Contains multiple files'),
    missing_file: T('缺少文件信息', 'Missing file information'),
    visibility_not_public: T('公开范围不是 Anyone with the link', 'Visibility is not "Anyone with the link"'),
    expiry_missing_or_unlimited: T('缺少有效期或永不过期', 'Missing expiry or never expires'),
    expiry_exceeds_48h: T('有效期超过 48 小时', 'Expiry exceeds 48 hours'),
    expiry_invalid: T('有效期无效', 'Invalid expiry'),
    missing_task_detail: T('缺少计划任务名称', 'Missing scheduled task name'),
    task_name_mismatch: T('问题与详情中的任务名不一致', 'Task name in the question and details does not match'),
    missing_buttons: T('缺少 Allow / Deny 按钮', 'Missing Allow / Deny buttons'),
    ambiguous_buttons: T('Allow / Deny 按钮不明确', 'Allow / Deny buttons are ambiguous'),
    rule_matched: T('规则匹配', 'Rule matched'),
    unknown: T('待核对', 'Needs review'),
  };

  const DECISION_LABELS = {
    auto_approved: T('已自动批准', 'Auto-approved'),
    needs_user_review: T('待人工核对', 'Needs manual review'),
    blocked: T('已阻止', 'Blocked'),
  };

  function visibilityLabel(value) {
    return value === 'anyone_with_link'
      ? 'Anyone with the link'
      : T('其他/未知', 'Other / unknown');
  }

  function renderTaskApproval() {
    const pendingEl = $('task-approval-pending');
    const rulesEl = $('task-approval-rules');
    const reportEl = $('task-approval-report');
    if (!pendingEl || !rulesEl || !reportEl) return;
    const pending = Array.isArray(taskApprovalState.pending) ? taskApprovalState.pending : [];
    const rules = Array.isArray(taskApprovalState.rules) ? taskApprovalState.rules : [];
    const report = Array.isArray(taskApprovalState.report) ? taskApprovalState.report : [];

    $('task-approval-pending-note').textContent = pending.length
      ? T(`${pending.length} 项待核对`, `${pending.length} to review`)
      : T('无', 'None');
    pendingEl.innerHTML = pending.length
      ? `<div class="task-list">${pending.map((item) => `
          <div class="task-item">
            <div class="row"><span class="label">${esc(T('账号', 'Account'))}</span><span>${esc(item.alias || item.accountId)}</span></div>
            <div class="row"><span class="label">${esc(T('任务', 'Task'))}</span><code>${esc(item.taskName || T('（未识别）', '(unrecognized)'))}</code></div>
            <div class="row"><span class="label">${esc(T('文件类型', 'File type'))}</span><span>${esc(item.fileType === 'zip' ? 'ZIP' : T('其他/未知', 'Other / unknown'))}</span></div>
            <div class="row"><span class="label">${esc(T('公开范围', 'Visibility'))}</span><span>${esc(visibilityLabel(item.visibility))}</span></div>
            <div class="row"><span class="label">${esc(T('有效期', 'Expiry'))}</span><span>${item.expiresInHours == null ? esc(T('未知', 'Unknown')) : esc(T(`${item.expiresInHours} 小时`, `${item.expiresInHours} hours`))}</span></div>
            <div class="row"><span class="label">${esc(T('原因', 'Reason'))}</span><span>${esc(REASON_LABELS[item.reason] || item.reason || T('待核对', 'Needs review'))}</span></div>
            ${item.rememberable
              ? `<div class="row"><button type="button" data-remember-account="${esc(item.accountId)}" data-remember-task="${esc(item.taskName)}">${esc(T('记住并允许此任务', 'Remember and allow this task'))}</button></div>`
              : `<p class="note">${esc(T('此卡片不满足自动批准条件，只能人工处理。', 'This card does not meet the auto-approval conditions and must be handled manually.'))}</p>`}
          </div>`).join('')}</div>`
      : `<p class="note">${esc(T('当前没有待核对的 ZIP 交付卡片。', 'There are no ZIP delivery cards to review.'))}</p>`;

    $('task-approval-rules-note').textContent = rules.length
      ? T(`${rules.length} 条`, `${rules.length} rule(s)`)
      : T('无', 'None');
    rulesEl.innerHTML = rules.length
      ? `<div class="task-list">${rules.map((rule) => `
          <div class="task-item">
            <div class="row"><span class="label">${esc(T('账号', 'Account'))}</span><span>${esc(rule.alias || rule.accountId)}</span></div>
            <div class="row"><span class="label">${esc(T('任务', 'Task'))}</span><code>${esc(rule.taskName)}</code></div>
            <div class="row"><span class="label">${esc(T('范围', 'Scope'))}</span><span>${esc(T('ZIP 公开链接 · ≤48 小时', 'Public ZIP link · ≤48 hours'))}</span></div>
            <div class="row"><span class="label">${esc(T('记住于', 'Remembered at'))}</span><span>${esc(formatTime(rule.createdAt))}</span></div>
            <div class="row"><button type="button" data-remove-account="${esc(rule.accountId)}" data-remove-task="${esc(rule.taskName)}">${esc(T('移除规则', 'Remove rule'))}</button></div>
          </div>`).join('')}</div>`
      : `<p class="note">${esc(T('还没有记住任何任务规则。等卡片出现在「待核对」后点「记住并允许此任务」。', 'No task rules remembered yet. When a card appears under "To review", click "Remember and allow this task".'))}</p>`;

    $('task-approval-report-note').textContent = report.length
      ? T(`最近 ${report.length} 条`, `Last ${report.length}`)
      : T('无', 'None');
    reportEl.innerHTML = report.length
      ? `<div class="task-list">${report.map((entry) => `
          <div class="task-item">
            <div class="row"><span class="label">${esc(T('时间', 'Time'))}</span><span>${esc(formatTime(entry.at))}</span></div>
            <div class="row"><span class="label">${esc(T('账号', 'Account'))}</span><span>${esc(entry.alias || entry.accountId)}</span></div>
            <div class="row"><span class="label">${esc(T('任务', 'Task'))}</span><code>${esc(entry.taskName)}</code></div>
            <div class="row"><span class="label">${esc(T('元数据', 'Metadata'))}</span><span>${esc(entry.fileType === 'zip' ? 'ZIP' : T('其他', 'Other'))} · ${esc(visibilityLabel(entry.visibility))} · ${entry.expiresInHours == null ? esc(T('未知', 'Unknown')) : esc(T(`${entry.expiresInHours} 小时`, `${entry.expiresInHours} hours`))}</span></div>
            <div class="row"><span class="label">${esc(T('结果', 'Result'))}</span><span>${esc(DECISION_LABELS[entry.decision] || entry.decision)} · ${esc(REASON_LABELS[entry.reason] || entry.reason || '')}</span></div>
          </div>`).join('')}</div>`
      : `<p class="note">${esc(T('暂无审批记录。', 'No approval records yet.'))}</p>`;
  }

  async function refreshTaskApproval() {
    if (!api || typeof api.getTaskApprovalState !== 'function') return;
    if (taskApprovalLoading) return;
    taskApprovalLoading = true;
    try {
      const result = await api.getTaskApprovalState();
      if (result?.ok) {
        taskApprovalState = result;
        renderTaskApproval();
      }
    } catch { /* ignore transient refresh errors */ }
    finally {
      taskApprovalLoading = false;
    }
  }

  let toastTimer = null;
  function toast(message) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  function filteredGroupAccounts() {
    const query = groupQuery.trim().toLowerCase();
    return query
      ? groupAccounts.filter((account) => String(account.alias || '').toLowerCase().includes(query))
      : groupAccounts;
  }

  function renderGroupAccounts() {
    const box = $('group-accounts');
    if (!box) return;
    const list = filteredGroupAccounts();
    if (!groupAccounts.length) {
      box.innerHTML = `<div class="group-empty">${esc(T('还没有 Muse 账号。', 'No Muse accounts yet.'))}</div>`;
    } else if (!list.length) {
      box.innerHTML = `<div class="group-empty">${esc(T(`没有匹配「${groupQuery.trim()}」的账号。`, `No accounts match "${groupQuery.trim()}".`))}</div>`;
    } else {
      box.innerHTML = list.map((account) => `
        <label class="group-account${groupSelected.has(account.id) ? ' is-selected' : ''}">
          <input type="checkbox" value="${esc(account.id)}" ${groupSelected.has(account.id) ? 'checked' : ''} />
          <span title="${esc(account.alias)}">${esc(account.alias)}</span>
        </label>`).join('');
    }
    const count = $('group-selected-count');
    if (count) count.textContent = T(`已选 ${groupSelected.size} 个账号`, `${groupSelected.size} account(s) selected`);
  }

  function renderUpdate() {
    const currentEl = $('update-current');
    if (!currentEl) return;
    const state = updateState || {
      supported: false,
      mode: 'unavailable',
      status: 'unsupported',
      currentVersion: info?.version || '',
    };
    const view = updateView?.buildUpdateView
      ? updateView.buildUpdateView(state, ui.isEnglish)
      : null;
    if (!view) return;
    currentEl.textContent = view.currentVersion ? `v${view.currentVersion}` : '—';
    $('update-status').textContent = view.statusText;
    const availableRow = $('update-available-row');
    if (availableRow) {
      availableRow.hidden = !view.showAvailable;
      $('update-available').textContent = view.availableVersion ? `v${view.availableVersion}` : '—';
    }
    const progressRow = $('update-progress-row');
    if (progressRow) {
      progressRow.hidden = !view.showProgress;
      const progress = $('update-progress');
      if (progress) progress.value = view.percent;
      $('update-progress-text').textContent = view.progressText || '—';
    }
    const errorEl = $('update-error');
    if (errorEl) {
      errorEl.hidden = !view.detail;
      errorEl.textContent = view.detail || '';
    }
    const notesWrap = $('update-notes-wrap');
    if (notesWrap) {
      notesWrap.hidden = !view.showNotes;
      $('update-notes').textContent = view.notes || '';
    }
    const action = $('update-action');
    if (action) {
      action.hidden = !view.action;
      action.disabled = !view.action || updateBusy || view.busy;
      action.textContent = view.action?.label || '';
      action.dataset.action = view.action?.type || '';
      action.classList.toggle('primary', view.action?.type === 'download' || view.action?.type === 'install');
    }
  }

  function applyUpdateState(next) {
    if (!next || typeof next !== 'object') return;
    updateState = next;
    renderUpdate();
  }

  async function load() {
    info = await api.info();
    $('version').textContent = `${info.appName} ${info.version}`;
    $('kernel').textContent = `Electron ${info.electron} · Chromium ${info.chrome} · Node ${info.node}`;
    $('accounts').textContent = T(`${info.accounts} 个 Muse 账号`, `${info.accounts} Muse account(s)`);
    $('campus-url').textContent = info.campusUrl || T('（园区服务尚未就绪）', '(campus service not ready yet)');
    $('data-dir').textContent = info.dataDir;
    const downloadDir = $('download-dir');
    if (downloadDir) downloadDir.textContent = info.downloadDir || '—';
    const autoApprove = $('auto-approve-toggle');
    if (autoApprove) autoApprove.checked = info.museAutoApprove === true;
    const backgroundAutoApprove = $('background-auto-approve-toggle');
    if (backgroundAutoApprove) backgroundAutoApprove.checked = info.backgroundAutoApprove === true;
    if (api && typeof api.getUpdateState === 'function') {
      try {
        const result = await api.getUpdateState();
        if (result?.state) applyUpdateState(result.state);
      } catch { /* leave the update card in the unavailable state */ }
    }
    renderUpdate();
    if (api && typeof api.listAccounts === 'function') {
      try {
        const group = await api.listAccounts();
        if (group?.ok) {
          groupAccounts = Array.isArray(group.accounts) ? group.accounts : [];
          const known = new Set(groupAccounts.map((account) => account.id));
          groupSelected = new Set([...groupSelected].filter((id) => known.has(id)));
          renderGroupAccounts();
        }
      } catch { /* ignore */ }
    }
  }

  const groupSearch = $('group-search');
  if (groupSearch) {
    groupSearch.addEventListener('input', () => {
      groupQuery = groupSearch.value || '';
      renderGroupAccounts();
    });
  }
  const groupBox = $('group-accounts');
  if (groupBox) {
    groupBox.addEventListener('change', (event) => {
      const input = event.target?.closest?.('input[type="checkbox"]');
      if (!input) return;
      if (input.checked) groupSelected.add(input.value);
      else groupSelected.delete(input.value);
      input.closest('.group-account')?.classList.toggle('is-selected', input.checked);
      const count = $('group-selected-count');
      if (count) count.textContent = T(`已选 ${groupSelected.size} 个账号`, `${groupSelected.size} account(s) selected`);
    });
  }
  const selectVisibleGroup = $('group-select-visible');
  if (selectVisibleGroup) {
    selectVisibleGroup.addEventListener('click', () => {
      for (const account of filteredGroupAccounts()) groupSelected.add(account.id);
      renderGroupAccounts();
    });
  }
  const clearGroup = $('group-clear');
  if (clearGroup) {
    clearGroup.addEventListener('click', () => {
      groupSelected.clear();
      renderGroupAccounts();
    });
  }

  const autoApproveToggle = $('auto-approve-toggle');
  if (autoApproveToggle) {
    let savingAuto = false;
    autoApproveToggle.addEventListener('change', async () => {
      if (savingAuto) return;
      savingAuto = true;
      autoApproveToggle.disabled = true;
      const next = autoApproveToggle.checked;
      try {
        const result = await api.setAutoApprove(next);
        if (result?.ok === false) {
          autoApproveToggle.checked = !next;
          toast(T(`保存失败：${result.error || '未知错误'}`, `Save failed: ${result.error || 'unknown error'}`));
        } else {
          toast(next
            ? T('已开启 Muse 网页自动同意（Allow once / 允许）', 'Muse web auto-approval enabled (Allow once / Allow)')
            : T('已关闭 Muse 网页自动授权', 'Muse web auto-approval disabled'));
        }
      } catch (error) {
        autoApproveToggle.checked = !next;
        toast(T(`保存失败：${error?.message || error}`, `Save failed: ${error?.message || error}`));
      } finally {
        savingAuto = false;
        autoApproveToggle.disabled = false;
      }
    });
  }

  $('open-data').addEventListener('click', async () => {
    const result = await api.openDataDir();
    if (result?.ok === false) toast(T(`无法打开数据目录：${result.error || '未知错误'}`, `Cannot open data folder: ${result.error || 'unknown error'}`));
  });
  const backgroundToggle = $('background-auto-approve-toggle');
  if (backgroundToggle) {
    backgroundToggle.addEventListener('change', async () => {
      const next = backgroundToggle.checked;
      backgroundToggle.disabled = true;
      try {
        const result = await api.setBackgroundAutoApprove(next);
        if (result?.ok === false) { backgroundToggle.checked = !next; toast(T(`保存失败：${result.error || '未知错误'}`, `Save failed: ${result.error || 'unknown error'}`)); }
        else toast(next ? T('已开启后台自动授权（隐藏窗口）', 'Background auto-approval enabled') : T('已关闭后台自动授权', 'Background auto-approval disabled'));
      } catch (error) { backgroundToggle.checked = !next; toast(T(`保存失败：${error?.message || error}`, `Save failed: ${error?.message || error}`)); }
      finally { backgroundToggle.disabled = false; }
    });
  }
  const chooseDownload = $('choose-download-dir');
  if (chooseDownload) {
    chooseDownload.addEventListener('click', async () => {
      try {
        const result = await api.chooseDownloadDir();
        if (result?.ok) { $('download-dir').textContent = result.downloadDir; toast(T('已保存默认下载位置', 'Default download folder saved')); }
        else if (!result?.canceled) toast(T(`保存失败：${result?.error || '未知错误'}`, `Save failed: ${result?.error || 'unknown error'}`));
      } catch (error) { toast(T(`保存失败：${error?.message || error}`, `Save failed: ${error?.message || error}`)); }
    });
  }
  const openDownload = $('open-download-dir');
  if (openDownload) {
    openDownload.addEventListener('click', async () => {
      const result = await api.openDownloadDir();
      if (result?.ok === false) toast(T(`无法打开下载目录：${result.error || '未知错误'}`, `Cannot open download folder: ${result.error || 'unknown error'}`));
    });
  }
  function summarizeGroupResult(result) {
    const results = Array.isArray(result?.results) ? result.results : [];
    const summary = result?.summary && typeof result.summary === 'object' ? result.summary : null;
    const statusOf = (item) => (
      typeof item?.status === 'string'
        ? item.status
        : (item?.ok === true ? 'confirmed' : 'failed')
    );
    const count = (key) => {
      if (summary && Number.isFinite(Number(summary[key]))) return Number(summary[key]);
      return results.filter((item) => {
        const status = statusOf(item);
        if (key === 'confirmed') return status === 'confirmed';
        if (key === 'attempted') return status === 'attempted' || status === 'pending';
        return status !== 'confirmed' && status !== 'attempted' && status !== 'pending';
      }).length;
    };
    return {
      confirmed: count('confirmed'),
      attempted: count('attempted'),
      failed: count('failed'),
      total: summary && Number.isFinite(Number(summary.total)) ? Number(summary.total) : results.length,
    };
  }

  const sendGroup = $('send-group-message');
  if (sendGroup) {
    sendGroup.addEventListener('click', async () => {
      const accountIds = [...groupSelected];
      const text = String($('group-message')?.value || '').trim();
      if (!accountIds.length || !text) { toast(T('请选择账号并输入消息', 'Choose accounts and enter a message')); return; }
      sendGroup.disabled = true;
      const statusEl = $('group-status');
      if (statusEl) statusEl.textContent = T('正在尝试提交…', 'Attempting submission…');
      try {
        const result = await api.sendGroupMessage({ accountIds, text });
        const results = Array.isArray(result?.results) ? result.results : [];
        if (result?.error && !results.length) {
          const message = T(`群发未开始：${result.error}`, `Group send not started: ${result.error}`);
          if (statusEl) statusEl.textContent = message;
          toast(message);
          return;
        }
        const summary = summarizeGroupResult(result);
        const total = summary.total || accountIds.length;
        const message = T(
          `已确认 ${summary.confirmed} 个，已尝试待确认 ${summary.attempted} 个，失败 ${summary.failed} 个（共 ${total} 个账号）`,
          `Confirmed ${summary.confirmed}, attempted awaiting confirmation ${summary.attempted}, failed ${summary.failed} (of ${total} accounts)`,
        );
        if (statusEl) statusEl.textContent = message;
        toast(message);
      } catch (error) {
        const message = T(`群发请求失败：${error?.message || error}`, `Group send request failed: ${error?.message || error}`);
        if (statusEl) statusEl.textContent = message;
        toast(message);
      }
      finally { sendGroup.disabled = false; }
    });
  }
  $('open-browser').addEventListener('click', async () => {
    const result = await api.openCampusBrowser();
    if (result?.ok === false) toast(T('园区服务尚未就绪', 'Campus service is not ready yet'));
  });
  $('copy-url').addEventListener('click', async () => {
    if (!info?.campusUrl) { toast(T('园区服务尚未就绪', 'Campus service is not ready yet')); return; }
    try {
      await navigator.clipboard.writeText(info.campusUrl);
      toast(T('已复制园区地址', 'Campus URL copied'));
    } catch {
      toast(T('复制失败，请手动选择地址复制', 'Copy failed; select the address and copy it manually'));
    }
  });

  const taskApprovalCard = $('task-approval-card');
  if (taskApprovalCard) {
    taskApprovalCard.addEventListener('click', async (event) => {
      const target = event.target.closest?.('button');
      if (!target) return;
      if (target.dataset.rememberAccount && target.dataset.rememberTask) {
        target.disabled = true;
        try {
          const result = await api.addTaskApprovalRule({
            accountId: target.dataset.rememberAccount,
            taskName: target.dataset.rememberTask,
          });
          if (result?.ok) {
            toast(T('已记住该任务的 ZIP 交付规则', 'ZIP delivery rule remembered for this task'));
            await refreshTaskApproval();
          } else {
            toast(T(`保存失败：${result?.reason || '未知错误'}`, `Save failed: ${result?.reason || 'unknown error'}`));
            target.disabled = false;
          }
        } catch (error) {
          toast(T(`保存失败：${error?.message || error}`, `Save failed: ${error?.message || error}`));
          target.disabled = false;
        }
        return;
      }
      if (target.dataset.removeAccount && target.dataset.removeTask) {
        target.disabled = true;
        try {
          const result = await api.removeTaskApprovalRule({
            accountId: target.dataset.removeAccount,
            taskName: target.dataset.removeTask,
          });
          if (result?.ok) {
            toast(result.removed
              ? T('已移除规则', 'Rule removed')
              : T('规则已不存在', 'Rule no longer exists'));
            await refreshTaskApproval();
          } else {
            toast(T(`移除失败：${result?.reason || '未知错误'}`, `Remove failed: ${result?.reason || 'unknown error'}`));
            target.disabled = false;
          }
        } catch (error) {
          toast(T(`移除失败：${error?.message || error}`, `Remove failed: ${error?.message || error}`));
          target.disabled = false;
        }
      }
    });
    void refreshTaskApproval();
    setInterval(() => { void refreshTaskApproval(); }, 1500);
  }

  const updateAction = $('update-action');
  if (updateAction) {
    updateAction.addEventListener('click', async () => {
      if (updateBusy || !updateState) return;
      const view = updateView?.buildUpdateView
        ? updateView.buildUpdateView(updateState, ui.isEnglish)
        : null;
      const action = view?.action?.type;
      if (!action) return;
      if (action === 'install') {
        const confirmed = window.confirm(T(
          '将关闭应用并重启以安装更新。账号与园区数据会保留。继续吗？',
          'The app will close and restart to install the update. Accounts and campus data are kept. Continue?',
        ));
        if (!confirmed) return;
      }
      updateBusy = true;
      renderUpdate();
      try {
        let result = null;
        if (action === 'check') result = await api.checkForUpdates();
        else if (action === 'download') result = await api.downloadUpdate();
        else if (action === 'install') result = await api.installUpdate();
        if (result?.state) applyUpdateState(result.state);
        if (result?.ok === false && result.code === 'untrusted_caller') {
          toast(T('更新请求来源不受信任', 'The update request came from an untrusted sender'));
        }
      } catch (error) {
        toast(T(`更新操作失败：${error?.message || error}`, `Update action failed: ${error?.message || error}`));
      } finally {
        updateBusy = false;
        renderUpdate();
      }
    });
  }

  if (api && typeof api.onUpdateState === 'function') {
    api.onUpdateState((state) => applyUpdateState(state));
  }

  const telegramCard = $('telegram-card');
  if (telegramCard) {
    const saveButton = $('telegram-save');
    const testButton = $('telegram-test');
    const proxyInput = $('telegram-proxy');
    if (proxyInput) {
      proxyInput.addEventListener('input', () => { telegramProxyDirty = true; });
    }
    const setBusy = (busy) => {
      telegramBusy = busy;
      if (saveButton) saveButton.disabled = busy;
      if (testButton) testButton.disabled = busy;
    };
    if (saveButton) {
      saveButton.addEventListener('click', async () => {
        if (telegramBusy) return;
        setBusy(true);
        try {
          const result = await api.saveTelegramConfig(readTelegramDraft());
          if (result?.ok) {
            telegramState = result.state;
            fillTelegramForm(result.state);
            toast(T('Telegram 推送设置已保存', 'Telegram push settings saved'));
          } else {
            const message = result?.error || T('未知错误', 'unknown error');
            renderTelegramStatus({ lastError: message });
            toast(T(`保存失败：${message}`, `Save failed: ${message}`));
          }
        } catch (error) {
          const message = String(error?.message || error);
          renderTelegramStatus({ lastError: message });
          toast(T(`保存失败：${message}`, `Save failed: ${message}`));
        } finally {
          setBusy(false);
        }
      });
    }
    if (testButton) {
      testButton.addEventListener('click', async () => {
        if (telegramBusy) return;
        setBusy(true);
        const statusEl = $('telegram-status');
        if (statusEl) statusEl.textContent = T('正在发送测试消息…', 'Sending test message…');
        try {
          const result = await api.testTelegram(readTelegramDraft());
          if (result?.ok) {
            if (statusEl) statusEl.textContent = T('测试消息已发送，请在 Telegram 中查看。', 'Test message sent; check Telegram.');
            toast(T('测试消息已发送', 'Test message sent'));
          } else {
            const message = result?.error || T('未知错误', 'unknown error');
            if (statusEl) statusEl.textContent = T(`测试失败：${message}`, `Test failed: ${message}`);
            toast(T(`测试失败：${message}`, `Test failed: ${message}`));
          }
        } catch (error) {
          const message = String(error?.message || error);
          if (statusEl) statusEl.textContent = T(`测试失败：${message}`, `Test failed: ${message}`);
          toast(T(`测试失败：${message}`, `Test failed: ${message}`));
        } finally {
          setBusy(false);
        }
      });
    }
    void loadTelegram();
    setInterval(() => { void refreshTelegramStatus(); }, 2500);
  }

  void load();
})();
