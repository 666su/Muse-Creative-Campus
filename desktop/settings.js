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
    autoApproveNote: 'When enabled, every Muse account window automatically clicks the "Allow once / Allow" style buttons that appear on the page. It applies immediately to open account windows and is inherited by new ones. Make sure scheduled tasks in the account are allowed to be auto-approved (including sharing information, uploading files and reading web pages). The two-step "A task needs review / Needs review" delivery cards are not approved by this switch: they open the details first, and only the ZIP public-link rules remembered below (per account + scheduled task name) auto-click Allow on the matching card; unmatched or sensitive requests stay for you to review.',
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
    const autoApprove = $('auto-approve-toggle');
    if (autoApprove) autoApprove.checked = info.museAutoApprove === true;
    if (api && typeof api.getUpdateState === 'function') {
      try {
        const result = await api.getUpdateState();
        if (result?.state) applyUpdateState(result.state);
      } catch { /* leave the update card in the unavailable state */ }
    }
    renderUpdate();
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

  void load();
})();
