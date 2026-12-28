// Settings window (minimal, read-only info + data/campus helpers).
(function () {
  const api = window.campusSettings;
  const $ = (id) => document.getElementById(id);
  let info = null;
  let taskApprovalState = { pending: [], rules: [], report: [] };
  let taskApprovalLoading = false;

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function formatTime(ms) {
    if (!Number.isFinite(Number(ms))) return '—';
    try {
      return new Date(Number(ms)).toLocaleString('zh-CN', { hour12: false });
    } catch {
      return '—';
    }
  }

  const REASON_LABELS = {
    rule_not_authorized: '规则未授权（等待你核对）',
    sensitive_request: '敏感请求（财务/账号/权限等），已阻止自动批准',
    file_not_zip: '文件不是 ZIP',
    multiple_files: '包含多个文件',
    missing_file: '缺少文件信息',
    visibility_not_public: '公开范围不是 Anyone with the link',
    expiry_missing_or_unlimited: '缺少有效期或永不过期',
    expiry_exceeds_48h: '有效期超过 48 小时',
    expiry_invalid: '有效期无效',
    missing_task_detail: '缺少计划任务名称',
    task_name_mismatch: '问题与详情中的任务名不一致',
    missing_buttons: '缺少 Allow / Deny 按钮',
    ambiguous_buttons: 'Allow / Deny 按钮不明确',
    rule_matched: '规则匹配',
    unknown: '待核对',
  };

  const DECISION_LABELS = {
    auto_approved: '已自动批准',
    needs_user_review: '待人工核对',
    blocked: '已阻止',
  };

  function visibilityLabel(value) {
    return value === 'anyone_with_link' ? 'Anyone with the link' : '其他/未知';
  }

  function renderTaskApproval() {
    const pendingEl = $('task-approval-pending');
    const rulesEl = $('task-approval-rules');
    const reportEl = $('task-approval-report');
    if (!pendingEl || !rulesEl || !reportEl) return;
    const pending = Array.isArray(taskApprovalState.pending) ? taskApprovalState.pending : [];
    const rules = Array.isArray(taskApprovalState.rules) ? taskApprovalState.rules : [];
    const report = Array.isArray(taskApprovalState.report) ? taskApprovalState.report : [];

    $('task-approval-pending-note').textContent = pending.length ? `${pending.length} 项待核对` : '无';
    pendingEl.innerHTML = pending.length
      ? `<div class="task-list">${pending.map((item) => `
          <div class="task-item">
            <div class="row"><span class="label">账号</span><span>${esc(item.alias || item.accountId)}</span></div>
            <div class="row"><span class="label">任务</span><code>${esc(item.taskName || '（未识别）')}</code></div>
            <div class="row"><span class="label">文件类型</span><span>${esc(item.fileType === 'zip' ? 'ZIP' : '其他/未知')}</span></div>
            <div class="row"><span class="label">公开范围</span><span>${esc(visibilityLabel(item.visibility))}</span></div>
            <div class="row"><span class="label">有效期</span><span>${item.expiresInHours == null ? '未知' : `${esc(item.expiresInHours)} 小时`}</span></div>
            <div class="row"><span class="label">原因</span><span>${esc(REASON_LABELS[item.reason] || item.reason || '待核对')}</span></div>
            ${item.rememberable
              ? `<div class="row"><button type="button" data-remember-account="${esc(item.accountId)}" data-remember-task="${esc(item.taskName)}">记住并允许此任务</button></div>`
              : '<p class="note">此卡片不满足自动批准条件，只能人工处理。</p>'}
          </div>`).join('')}</div>`
      : '<p class="note">当前没有待核对的 ZIP 交付卡片。</p>';

    $('task-approval-rules-note').textContent = rules.length ? `${rules.length} 条` : '无';
    rulesEl.innerHTML = rules.length
      ? `<div class="task-list">${rules.map((rule) => `
          <div class="task-item">
            <div class="row"><span class="label">账号</span><span>${esc(rule.alias || rule.accountId)}</span></div>
            <div class="row"><span class="label">任务</span><code>${esc(rule.taskName)}</code></div>
            <div class="row"><span class="label">范围</span><span>ZIP 公开链接 · ≤48 小时</span></div>
            <div class="row"><span class="label">记住于</span><span>${esc(formatTime(rule.createdAt))}</span></div>
            <div class="row"><button type="button" data-remove-account="${esc(rule.accountId)}" data-remove-task="${esc(rule.taskName)}">移除规则</button></div>
          </div>`).join('')}</div>`
      : '<p class="note">还没有记住任何任务规则。等卡片出现在「待核对」后点「记住并允许此任务」。</p>';

    $('task-approval-report-note').textContent = report.length ? `最近 ${report.length} 条` : '无';
    reportEl.innerHTML = report.length
      ? `<div class="task-list">${report.map((entry) => `
          <div class="task-item">
            <div class="row"><span class="label">时间</span><span>${esc(formatTime(entry.at))}</span></div>
            <div class="row"><span class="label">账号</span><span>${esc(entry.alias || entry.accountId)}</span></div>
            <div class="row"><span class="label">任务</span><code>${esc(entry.taskName)}</code></div>
            <div class="row"><span class="label">元数据</span><span>${esc(entry.fileType === 'zip' ? 'ZIP' : '其他')} · ${esc(visibilityLabel(entry.visibility))} · ${entry.expiresInHours == null ? '未知' : `${esc(entry.expiresInHours)} 小时`}</span></div>
            <div class="row"><span class="label">结果</span><span>${esc(DECISION_LABELS[entry.decision] || entry.decision)} · ${esc(REASON_LABELS[entry.reason] || entry.reason || '')}</span></div>
          </div>`).join('')}</div>`
      : '<p class="note">暂无审批记录。</p>';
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

  async function load() {
    info = await api.info();
    $('version').textContent = `${info.appName} ${info.version}`;
    $('kernel').textContent = `Electron ${info.electron} · Chromium ${info.chrome} · Node ${info.node}`;
    $('accounts').textContent = `${info.accounts} 个 Muse 账号`;
    $('campus-url').textContent = info.campusUrl || '（园区服务尚未就绪）';
    $('data-dir').textContent = info.dataDir;
    const autoApprove = $('auto-approve-toggle');
    if (autoApprove) autoApprove.checked = info.museAutoApprove === true;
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
          toast(`保存失败：${result.error || '未知错误'}`);
        } else {
          toast(next ? '已开启 Muse 网页自动同意（Allow once / 允许）' : '已关闭 Muse 网页自动授权');
        }
      } catch (error) {
        autoApproveToggle.checked = !next;
        toast(`保存失败：${error?.message || error}`);
      } finally {
        savingAuto = false;
        autoApproveToggle.disabled = false;
      }
    });
  }

  $('open-data').addEventListener('click', async () => {
    const result = await api.openDataDir();
    if (result?.ok === false) toast(`无法打开数据目录：${result.error || '未知错误'}`);
  });
  $('open-browser').addEventListener('click', async () => {
    const result = await api.openCampusBrowser();
    if (result?.ok === false) toast('园区服务尚未就绪');
  });
  $('copy-url').addEventListener('click', async () => {
    if (!info?.campusUrl) { toast('园区服务尚未就绪'); return; }
    try {
      await navigator.clipboard.writeText(info.campusUrl);
      toast('已复制园区地址');
    } catch {
      toast('复制失败，请手动选择地址复制');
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
            toast('已记住该任务的 ZIP 交付规则');
            await refreshTaskApproval();
          } else {
            toast(`保存失败：${result?.reason || '未知错误'}`);
            target.disabled = false;
          }
        } catch (error) {
          toast(`保存失败：${error?.message || error}`);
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
            toast(result.removed ? '已移除规则' : '规则已不存在');
            await refreshTaskApproval();
          } else {
            toast(`移除失败：${result?.reason || '未知错误'}`);
            target.disabled = false;
          }
        } catch (error) {
          toast(`移除失败：${error?.message || error}`);
          target.disabled = false;
        }
      }
    });
    void refreshTaskApproval();
    setInterval(() => { void refreshTaskApproval(); }, 1500);
  }

  void load();
})();
