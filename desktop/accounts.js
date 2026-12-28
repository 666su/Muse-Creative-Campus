// Account manager UI (Electron renderer, context-isolated; all actions go
// through window.campusAccounts -> IPC -> main process).
(function () {
  const api = window.campusAccounts;
  const listEl = document.getElementById('list');
  const toastEl = document.getElementById('toast');
  const aliasInput = document.getElementById('new-alias');
  const addBtn = document.getElementById('add-account');
  const openCampusBtn = document.getElementById('open-campus');
  const newEnvFields = document.getElementById('new-env-fields');
  const addErrorEl = document.getElementById('add-error');
  let state = {
    accounts: [],
    editingId: null,
    options: null,
    openEnv: new Set(),
  };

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
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 4200);
  }

  function setInlineError(el, message) {
    if (!el) return;
    if (message) {
      el.textContent = message;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.hidden = true;
    }
  }

  function networkLabel(account) {
    const network = account?.network || { mode: 'default' };
    if (network.mode === 'direct') return '直连';
    if (network.mode === 'fixed') {
      return account.nodeLabel ? `固定节点 ${account.nodeLabel}` : '固定节点（配置无效）';
    }
    return '默认';
  }

  function timezoneLabel(account) {
    return account?.timezone ? account.timezone : '跟随系统';
  }

  function envSummary(account) {
    const env = account.environment || {};
    return `${networkLabel(account)} · 时区 ${timezoneLabel(account)} · 语言 ${env.locale || '—'} · ${env.screen ? `${env.screen.width}×${env.screen.height}` : '—'}`;
  }

  function optionsSelect(items, selected, emptyLabel = null) {
    const opts = [];
    if (emptyLabel !== null) {
      opts.push(`<option value="" ${selected === '' ? 'selected' : ''}>${esc(emptyLabel)}</option>`);
    }
    for (const item of items || []) {
      const value = typeof item === 'string' ? item : item.value;
      const label = typeof item === 'string' ? item : item.label;
      opts.push(`<option value="${esc(value)}" ${String(selected) === String(value) ? 'selected' : ''}>${esc(label)}</option>`);
    }
    return opts.join('');
  }

  function envFormMarkup(account) {
    const options = state.options || { timezones: [], locales: [], screens: [], protocols: [], proxyTest: {} };
    const network = account?.network || { mode: 'default', node: null };
    const mode = network.mode || 'default';
    const node = network.node || {};
    const hasAuth = Boolean(node.hasAuth);
    const savedNode = mode === 'fixed' && network.node && !network.broken
      ? { protocol: network.node.protocol, host: network.node.host, port: network.node.port }
      : null;
    const proxyTest = options.proxyTest || {};
    const testService = proxyTest.label || proxyTest.endpoint || 'ipify（https://api64.ipify.org?format=json）';
    const testHint = proxyTest.error
      ? `测试探测服务配置无效：${proxyTest.error}`
      : `将经当前草稿固定节点访问 ${testService} 获取出口 IP；仅点击测试时请求，不保存设置，也不会改用直连。`;
    const timezone = account?.timezone || '';
    const browser = account?.browser || {};
    const localeValue = browser.localeAuto === false ? browser.locale : 'auto';
    const screenValue = browser.screenMode === 'fixed' && browser.screen
      ? `${browser.screen.width}x${browser.screen.height}`
      : 'auto';
    const timezonePresets = options.timezones || [];
    const hasTimezonePreset = timezonePresets.some((item) => item.value === timezone);
    const localeItems = (options.locales || []).slice();
    if (localeValue !== 'auto' && !localeItems.some((item) => item.value === localeValue)) {
      localeItems.push({ label: localeValue, value: localeValue });
    }
    const screenItems = [{ label: '自动（按账号 UUID 稳定生成，同叠号预设）', value: 'auto' }];
    for (const preset of options.screens || []) {
      screenItems.push({
        label: `${preset.width}×${preset.height}（可用高 ${preset.availHeight}，稳定）`,
        value: preset.id || `${preset.width}x${preset.height}`,
      });
    }
    const screenSelected = screenItems.some((item) => item.value === screenValue) ? screenValue : 'auto';
    const protocolLabels = { auto: '自动（按延迟选最低）', http: 'HTTP', https: 'HTTPS', socks5: 'SOCKS5' };
    const protocolItems = (options.protocols || ['auto', 'http', 'https', 'socks5']).map((value) => ({
      value,
      label: protocolLabels[value] || value,
    }));
    const presetOptions = timezonePresets.length
      ? timezonePresets.map((item) => `<option value="${esc(item.value)}" ${hasTimezonePreset && item.value === timezone ? 'selected' : ''}>${esc(item.label)}${item.value ? ` · ${esc(item.value)}` : ''}</option>`).join('')
      : '<option value="">跟随系统</option>';
    const nodeWarning = mode === 'fixed' && network.broken
      ? '<div class="last-error">已保存的固定节点配置无效或缺失。请重新填写协议、主机和端口，或明确切换为默认/直连；打开窗口时不会静默直连。</div>'
      : '';
    const authHint = hasAuth
      ? '<p class="hint-small">该账号已有加密保存的代理认证（界面不回显）。用户名/密码留空表示保持；填写任意一项将替换认证；勾选下方复选框可清除认证。</p>'
      : '';
    return `
      <div class="env-grid">
        <label class="field">
          <span>网络方式</span>
          <select data-env-mode>
            <option value="default" ${mode === 'default' ? 'selected' : ''}>默认（跟随系统代理）</option>
            <option value="direct" ${mode === 'direct' ? 'selected' : ''}>直连（绕过系统代理）</option>
            <option value="fixed" ${mode === 'fixed' ? 'selected' : ''}>固定节点（不可用时不会直连）</option>
          </select>
        </label>
        <label class="field">
          <span>语言</span>
          <select data-env-locale>${optionsSelect(localeItems, localeValue)}</select>
        </label>
        <label class="field">
          <span>IANA 时区</span>
          <div class="inline-inputs">
            <select data-env-timezone-preset aria-label="时区预设">${presetOptions}</select>
            <input type="text" data-env-timezone maxlength="64" placeholder="留空跟随系统，例如 Asia/Tokyo" value="${esc(timezone)}" autocomplete="off" spellcheck="false" />
          </div>
        </label>
        <label class="field">
          <span>显示尺寸</span>
          <select data-env-screen>${optionsSelect(screenItems, screenSelected)}</select>
        </label>
      </div>
      ${nodeWarning}
      <div class="env-node-fields" ${mode === 'fixed' ? '' : 'hidden'} data-env-has-auth="${hasAuth ? '1' : '0'}" data-env-saved-node="${esc(savedNode ? JSON.stringify(savedNode) : '')}">
        <div class="paste-row">
          <label class="field paste-field">
            <span>粘贴节点地址</span>
            <input type="text" data-env-paste-input maxlength="4096" placeholder="http(s)://[user:pass@]host:port、socks5://…，或 IP / host:port" autocomplete="off" spellcheck="false" />
          </label>
          <button type="button" data-env-paste-parse>识别并填入</button>
        </div>
        <div class="hint-small paste-status" data-env-paste-status hidden></div>
        <div class="env-grid node-grid">
          <label class="field">
            <span>协议</span>
            <select data-env-protocol>${optionsSelect(protocolItems, node.protocol || 'auto')}</select>
          </label>
          <label class="field">
            <span>主机</span>
            <input type="text" data-env-host maxlength="253" placeholder="IP 或域名" value="${esc(node.host || '')}" autocomplete="off" spellcheck="false" />
          </label>
          <label class="field">
            <span>端口</span>
            <input type="number" data-env-port min="1" max="65535" placeholder="8080" value="${node.port ? esc(node.port) : ''}" />
          </label>
          <label class="field">
            <span>用户名${hasAuth ? '（留空保持）' : ''}</span>
            <input type="text" data-env-username maxlength="255" placeholder="${hasAuth ? '已保存，不回显' : '可选'}" autocomplete="off" />
          </label>
          <label class="field">
            <span>密码${hasAuth ? '（留空保持）' : ''}</span>
            <input type="password" data-env-password maxlength="512" placeholder="${hasAuth ? '已保存，不回显' : '可选'}" autocomplete="new-password" />
          </label>
        </div>
        <label class="check-row" data-clear-auth-row ${hasAuth ? '' : 'hidden'}>
          <input type="checkbox" data-env-clear-auth />
          清除已保存的代理认证（改用无认证节点）
        </label>
        ${authHint}
        <div class="env-test-row">
          <button type="button" data-env-test>测试连接</button>
          <span class="hint-small" data-env-test-hint>${esc(testHint)}</span>
        </div>
        <div class="env-test-result" data-env-test-result role="status" aria-live="polite" hidden></div>
        <p class="hint-small">固定节点协议支持「自动」与 HTTP / HTTPS / SOCKS5（可选用户名密码认证）：选「自动」时，测试连接和每次打开账号窗口都会探测该节点的 HTTP/HTTPS/SOCKS5 隧道并选用握手延迟最低的可用协议（10 分钟内复用最快结果），未写协议的地址默认自动。不支持 VMess / VLESS / Shadowsocks / Trojan / Hysteria2 / TUIC / AnyTLS 等订阅节点协议。固定节点不可用或认证失败时不会改用直连。代理凭据只通过本机系统安全存储加密保存，不回显、不写入 accounts.json。已保存认证只会在测试节点的协议、主机、端口与本账号已保存节点完全一致时复用；导入新节点不会自动带出旧认证。</p>
      </div>
      <p class="hint-small">时区支持 IANA 名称（留空跟随系统）；语言可选按所选时区自动映射（同叠号）或显式指定；显示尺寸「自动」按账号 UUID 稳定生成；UA 使用去掉 Electron/应用标识的真实 Chromium Chrome UA。以上为稳定 per-account 环境字段，不包含 Canvas/WebGL/Audio 噪声，不承诺完整指纹。</p>
    `;
  }

  function envReadoutMarkup(account) {
    const env = account.environment || {};
    const browser = account.browser || {};
    const screen = env.screen || browser.screen || {};
    const localeAuto = browser.localeAuto !== false;
    const screenAuto = browser.screenMode !== 'fixed';
    return `<div class="env-readout">
      <div><span>时区</span><code>${esc(env.timezone || '跟随系统')}</code></div>
      <div><span>语言</span><code>${esc(env.locale || browser.locale || '—')}${localeAuto ? '（自动）' : ''}</code></div>
      <div><span>显示尺寸</span><code>${esc(screen.width ?? '—')}×${esc(screen.height ?? '—')}（可用高 ${esc(screen.availHeight ?? '—')}）${screenAuto ? '（自动稳定）' : ''}</code></div>
      <div><span>硬件字段</span><code>${esc(env.hardwareConcurrency ?? browser.hardwareConcurrency ?? '—')} 核 / ${esc(env.deviceMemory ?? browser.deviceMemory ?? '—')} GB</code></div>
      <div class="ua"><span>UA</span><code>${esc(env.userAgent || '—')}</code></div>
    </div>`;
  }

  function syncNodeFields(scope) {
    if (!scope) return;
    const mode = scope.querySelector('[data-env-mode]')?.value;
    const box = scope.querySelector('.env-node-fields');
    if (box) box.hidden = mode !== 'fixed';
  }

  const draftTestStates = new WeakMap();
  function draftTestState(scope) {
    let entry = draftTestStates.get(scope);
    if (!entry) {
      entry = { seq: 0, busy: false, hasOutput: false };
      draftTestStates.set(scope, entry);
    }
    return entry;
  }

  function setPasteStatus(scope, message, kind = 'info') {
    const el = scope?.querySelector('[data-env-paste-status]');
    if (!el) return;
    if (message) {
      el.textContent = message;
      el.dataset.kind = kind;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.dataset.kind = '';
      el.hidden = true;
    }
  }

  function setTestResult(scope, message, kind = 'info') {
    const el = scope?.querySelector('[data-env-test-result]');
    if (!el) return;
    if (message) {
      el.textContent = message;
      el.dataset.kind = kind;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.dataset.kind = '';
      el.hidden = true;
    }
  }

  function invalidateDraftTest(scope, { showNotice = true } = {}) {
    if (!scope) return;
    const entry = draftTestState(scope);
    const hadOutput = entry.busy || entry.hasOutput;
    entry.seq += 1;
    entry.busy = false;
    entry.hasOutput = false;
    const button = scope.querySelector('[data-env-test]');
    if (button) button.disabled = false;
    if (hadOutput) {
      if (showNotice) setTestResult(scope, '节点草稿已修改，旧测试结果已丢弃，请重新测试连接。', 'info');
      else setTestResult(scope, '', 'info');
    }
  }

  function isNodeDraftField(target) {
    return Boolean(target?.matches?.(
      '[data-env-protocol], [data-env-host], [data-env-port], [data-env-username], [data-env-password], [data-env-clear-auth]',
    ));
  }

  function savedNodeFromScope(scope) {
    const box = scope?.querySelector('.env-node-fields');
    const raw = box?.dataset.envSavedNode || '';
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function sameDraftNode(left, right) {
    if (!left || !right) return false;
    return String(left.protocol || '').toLowerCase() === String(right.protocol || '').toLowerCase()
      && String(left.host || '').toLowerCase() === String(right.host || '').toLowerCase()
      && Number(left.port) === Number(right.port);
  }

  function syncPasteInputMask(input) {
    if (!input) return;
    // Mask pasted URLs that appear to contain userinfo so an unparsed or
    // rejected credential-bearing link is not displayed in clear text.
    input.classList.toggle('masked', input.value.includes('@'));
  }

  async function applyPastedNode(scope) {
    if (!scope) return;
    const input = scope.querySelector('[data-env-paste-input]');
    if (!input) return;
    const raw = input.value;
    if (!raw.trim()) {
      setPasteStatus(scope, '请先把节点地址粘贴到上方输入框（Ctrl+V，不会自动读取系统剪贴板）。', 'info');
      return;
    }
    let response;
    try {
      response = await api.parseProxyNode(raw);
    } catch (error) {
      response = { ok: false, error: error?.message || '节点地址识别失败。' };
    }
    if (!scope.isConnected || input.value !== raw) return;
    if (!response?.ok || !response.result) {
      syncPasteInputMask(input);
      setPasteStatus(scope, response?.error || '节点地址识别失败。', 'error');
      return;
    }
    const parsed = response.result;
    const setField = (selector, value) => {
      const el = scope.querySelector(selector);
      if (el) el.value = value;
    };
    const clearBox = scope.querySelector('[data-env-clear-auth]');
    const savedNode = savedNodeFromScope(scope);
    const hasSavedAuth = scope.querySelector('.env-node-fields')?.dataset.envHasAuth === '1';
    invalidateDraftTest(scope, { showNotice: false });
    if (parsed.kind === 'url') {
      setField('[data-env-protocol]', parsed.fields.protocol);
      setField('[data-env-host]', parsed.fields.host);
      setField('[data-env-port]', parsed.fields.port);
      setField('[data-env-username]', parsed.fields.username || '');
      setField('[data-env-password]', parsed.fields.password || '');
      if (clearBox) clearBox.checked = false;
      let autoCleared = false;
      if (!parsed.hasCredentials && hasSavedAuth && savedNode && !sameDraftNode(parsed.node, savedNode)) {
        if (clearBox) clearBox.checked = true;
        autoCleared = true;
      }
      input.value = '';
      input.classList.remove('masked');
      let message = `已识别为 ${String(parsed.node.protocol).toUpperCase()} 节点并填入主机、端口${parsed.hasCredentials ? '与认证' : ''}；仅作用于当前草稿，点击现有保存后才会持久化。`;
      if (autoCleared) {
        message += ' 节点已变更且地址未包含认证，已勾选清除已保存的认证（仅保存后生效），如需保留请取消勾选。';
      } else if (!parsed.hasCredentials && hasSavedAuth && savedNode) {
        message += ' 地址未包含认证；已保存认证只会在节点完全一致时用于测试，新节点不会自动带出旧认证。';
      }
      setPasteStatus(scope, message, 'ok');
      return;
    }
    setField('[data-env-host]', parsed.fields.host);
    setField('[data-env-port]', parsed.fields.port || '');
    // Providers that sell "all-protocol" landing IPs accept several protocols
    // on the same port; schemeless address formats select "auto" so the app
    // probes HTTP/HTTPS/SOCKS5 at test/use time and picks the lowest latency.
    // Explicit http:// / https:// / socks5:// URLs keep their own scheme.
    setField('[data-env-protocol]', 'auto');
    const hasInputCredentials = Boolean(parsed.hasCredentials && parsed.credentials);
    if (hasInputCredentials) {
      // Credentials present in this pasted provider-format text belong to this
      // input's node; keep them in the draft (still unsaved and untested).
      setField('[data-env-username]', parsed.fields.username || '');
      setField('[data-env-password]', parsed.fields.password || '');
      if (clearBox) clearBox.checked = false;
    } else {
      // A host-only bare address carries no auth; never leave credentials from
      // an earlier draft (or paste) around for the new node.
      setField('[data-env-username]', '');
      setField('[data-env-password]', '');
    }
    input.value = '';
    input.classList.remove('masked');
    const missingPort = !parsed.fields.port;
    const addressLabel = `${parsed.fields.host}${parsed.fields.port ? `:${parsed.fields.port}` : ''}`;
    const message = hasInputCredentials
      ? `已识别为仅地址格式并填入 ${addressLabel} 与本次输入中的认证；协议已自动选择「自动（测试/使用时会探测 HTTP/HTTPS/SOCKS5 并选延迟最低的协议）」，也可手动指定${missingPort ? '；请补全缺失端口' : ''}，不会自动测试或保存，不会切换为直连。`
      : `已识别为仅地址：${addressLabel}；已清空草稿中的用户名/密码，协议已自动选择「自动（测试/使用时会探测 HTTP/HTTPS/SOCKS5 并选延迟最低的协议）」，也可手动指定${missingPort ? '，请补全缺失端口' : ''}，不会自动切换为直连。`;
    setPasteStatus(scope, message, 'info');
    if (missingPort) scope.querySelector('[data-env-port]')?.focus();
  }

  function collectTestPayload(scope) {
    const node = {
      protocol: scope.querySelector('[data-env-protocol]')?.value || '',
      host: scope.querySelector('[data-env-host]')?.value.trim() || '',
      port: scope.querySelector('[data-env-port]')?.value.trim() || '',
      username: scope.querySelector('[data-env-username]')?.value || '',
      password: scope.querySelector('[data-env-password]')?.value || '',
    };
    return {
      accountId: scope.dataset?.envForm || null,
      node,
      clearCredentials: Boolean(scope.querySelector('[data-env-clear-auth]')?.checked),
    };
  }

  async function runDraftConnectionTest(scope, button) {
    if (!scope || !button) return;
    const entry = draftTestState(scope);
    const seq = ++entry.seq;
    entry.busy = true;
    entry.hasOutput = true;
    button.disabled = true;
    setTestResult(scope, '正在测试当前草稿节点（不保存设置，也不会改用直连）…', 'info');
    let result;
    try {
      result = await api.testConnection(collectTestPayload(scope));
    } catch (error) {
      result = { ok: false, error: error?.message || '测试请求失败。' };
    }
    if (entry.seq !== seq || !scope.isConnected) return;
    entry.busy = false;
    entry.hasOutput = true;
    button.disabled = false;
    if (result?.ok) {
      const note = result.authNote ? ` ${result.authNote}` : '';
      let auto = '';
      if (result.autoProtocol) {
        const proto = String(result.autoProtocol.protocol).toUpperCase();
        auto = Number.isFinite(result.autoProtocol.latencyMs)
          ? `自动选择协议：${proto}（握手延迟 ${result.autoProtocol.latencyMs} ms${result.autoProtocol.cached ? '，缓存' : ''}） · `
          : `自动选择协议：${proto}（探测回退） · `;
      }
      setTestResult(scope, `${auto}实际出口 IP：${result.exitIp} · 延迟 ${result.latencyMs} ms${note}`, 'ok');
    } else {
      const note = result?.authNote ? ` ${result.authNote}` : '';
      setTestResult(scope, `测试失败：${result?.error || '未知错误'}${note}`, 'error');
    }
  }

  async function handleDraftActionClick(event) {
    const target = event.target.closest?.('button');
    if (!target) return false;
    const scope = scopeOf(target);
    if (!scope) return false;
    if (target.dataset.envPasteParse !== undefined) {
      await applyPastedNode(scope);
      return true;
    }
    if (target.dataset.envTest !== undefined) {
      await runDraftConnectionTest(scope, target);
      return true;
    }
    return false;
  }

  function renderNewEnv() {
    if (!newEnvFields || !state.options) return;
    newEnvFields.innerHTML = envFormMarkup(null);
    syncNodeFields(newEnvFields);
  }

  function render() {
    if (!state.accounts.length) {
      listEl.innerHTML = '<div class="empty">还没有 Muse 账号。<br />在上方填写名称与「节点与浏览器环境」后点「新增并登录 Muse」，会打开 muse.ai 登录窗口。</div>';
      return;
    }
    listEl.innerHTML = state.accounts.map((account, index, list) => {
      const editing = state.editingId === account.id;
      const isFirst = index === 0;
      const isLast = index === list.length - 1;
      const open = state.openEnv.has(account.id);
      const lastError = account.lastError
        ? `<div class="last-error" data-account-last-error>上次打开失败：${esc(account.lastError)}</div>`
        : '';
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
        ${lastError}
        ${editing
          ? `<div class="rename-row">
              <input type="text" maxlength="60" data-rename-input="${esc(account.id)}" value="${esc(account.alias)}" />
              <button type="button" class="primary" data-rename-save="${esc(account.id)}">保存</button>
              <button type="button" data-rename-cancel>取消</button>
            </div>`
          : ''}
        <details class="env-panel" data-env-panel="${esc(account.id)}" ${open ? 'open' : ''}>
          <summary>节点与浏览器环境<span class="env-summary">${esc(envSummary(account))}</span></summary>
          <div class="env-form" data-env-form="${esc(account.id)}">
            ${envFormMarkup(account)}
            ${envReadoutMarkup(account)}
            <div class="env-actions">
              <button type="button" class="primary" data-env-save="${esc(account.id)}">保存节点与环境</button>
              <span class="hint-small">保存后对目标账号下次打开生效（不影响已打开窗口）</span>
            </div>
            <div class="form-error" data-env-error hidden></div>
          </div>
        </details>
        <div class="actions">
          <button type="button" class="primary" data-open="${esc(account.id)}">打开云端对话页</button>
          <button type="button" data-move-up="${esc(account.id)}" title="上移一位" ${isFirst ? 'disabled' : ''}>↑ 上移</button>
          <button type="button" data-move-down="${esc(account.id)}" title="下移一位" ${isLast ? 'disabled' : ''}>↓ 下移</button>
          <button type="button" data-rename="${esc(account.id)}">重命名</button>
          <button type="button" class="danger" data-remove="${esc(account.id)}">删除</button>
        </div>
      </section>`;
    }).join('');
    if (state.editingId) {
      const input = listEl.querySelector(`[data-rename-input="${CSS.escape(state.editingId)}"]`);
      if (input) { input.focus(); input.select(); }
    }
  }

  async function refresh() {
    const listed = await api.list();
    state.accounts = listed?.accounts || [];
    if (listed?.options) state.options = listed.options;
    renderNewEnv();
    render();
  }

  function collectPayload(scope) {
    if (!scope) throw new Error('找不到环境配置表单');
    const mode = scope.querySelector('[data-env-mode]')?.value || 'default';
    const node = {
      protocol: scope.querySelector('[data-env-protocol]')?.value || '',
      host: scope.querySelector('[data-env-host]')?.value.trim() || '',
      port: scope.querySelector('[data-env-port]')?.value.trim() || '',
      username: scope.querySelector('[data-env-username]')?.value || '',
      password: scope.querySelector('[data-env-password]')?.value || '',
    };
    const clearCredentials = Boolean(scope.querySelector('[data-env-clear-auth]')?.checked);
    return {
      network: mode === 'fixed'
        ? { mode, node, clearCredentials }
        : { mode },
      timezone: scope.querySelector('[data-env-timezone]')?.value.trim() || '',
      browser: {
        locale: scope.querySelector('[data-env-locale]')?.value || 'auto',
        screen: scope.querySelector('[data-env-screen]')?.value || 'auto',
      },
    };
  }

  addBtn.addEventListener('click', async () => {
    const alias = aliasInput.value.trim();
    setInlineError(addErrorEl, '');
    addBtn.disabled = true;
    try {
      const payload = { alias, ...collectPayload(newEnvFields) };
      const result = await api.create(payload);
      if (!result?.ok) {
        const message = result?.error || '新增账号失败';
        setInlineError(addErrorEl, message);
        toast(`新增失败：${message}`);
        return;
      }
      aliasInput.value = '';
      await refresh();
      toast(`已新增账号「${result.account?.alias || alias}」，已按配置打开 Muse 登录窗口`);
    } catch (error) {
      const message = error?.message || String(error);
      setInlineError(addErrorEl, message);
      toast(`新增失败：${message}`);
    } finally {
      addBtn.disabled = false;
    }
  });

  aliasInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') addBtn.click();
  });

  openCampusBtn.addEventListener('click', () => api.openCampus());

  function scopeOf(target) {
    return target.closest('[data-env-form]') || target.closest('[data-env-scope]');
  }

  function onEnvFieldChange(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const scope = scopeOf(target);
    if (!scope) return;
    if (target.matches('[data-env-mode]')) {
      syncNodeFields(scope);
      setPasteStatus(scope, '', 'info');
      invalidateDraftTest(scope, { showNotice: true });
    } else if (target.matches('[data-env-timezone-preset]')) {
      const input = scope.querySelector('[data-env-timezone]');
      if (input) input.value = target.value;
    } else if (isNodeDraftField(target)) {
      setPasteStatus(scope, '', 'info');
      invalidateDraftTest(scope, { showNotice: true });
    }
  }
  listEl.addEventListener('change', onEnvFieldChange);
  newEnvFields.addEventListener('change', onEnvFieldChange);

  function onEnvFieldInput(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const scope = scopeOf(target);
    if (!scope) return;
    if (target.matches?.('[data-env-paste-input]')) {
      syncPasteInputMask(target);
    } else if (isNodeDraftField(target)) {
      setPasteStatus(scope, '', 'info');
      invalidateDraftTest(scope, { showNotice: true });
    }
  }
  listEl.addEventListener('input', onEnvFieldInput);
  newEnvFields.addEventListener('input', onEnvFieldInput);

  function onPasteInput(event) {
    const target = event.target;
    if (!(target instanceof Element) || !target.matches('[data-env-paste-input]')) return;
    const scope = scopeOf(target);
    if (!scope) return;
    setTimeout(() => { void applyPastedNode(scope); }, 0);
  }
  listEl.addEventListener('paste', onPasteInput);
  newEnvFields.addEventListener('paste', onPasteInput);

  async function onDraftClick(event) {
    const handled = await handleDraftActionClick(event);
    if (!handled) return;
  }
  listEl.addEventListener('click', async (event) => {
    const target = event.target.closest?.('button');
    if (target && (target.dataset.envPasteParse !== undefined || target.dataset.envTest !== undefined)) {
      await onDraftClick(event);
    }
  });
  newEnvFields.addEventListener('click', async (event) => {
    await onDraftClick(event);
  });

  listEl.addEventListener('click', async (event) => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.dataset.envPasteParse !== undefined || target.dataset.envTest !== undefined) return;
    if (target.dataset.copy) {
      try {
        await navigator.clipboard.writeText(target.dataset.copy);
        toast('已复制账号 UUID');
      } catch {
        toast('复制失败，请手动选择文本复制');
      }
      return;
    }
    if (target.dataset.envSave) {
      const id = target.dataset.envSave;
      const scope = listEl.querySelector(`[data-env-form="${CSS.escape(id)}"]`);
      const errorEl = scope?.querySelector('[data-env-error]');
      setInlineError(errorEl, '');
      target.disabled = true;
      try {
        const result = await api.updateSettings(id, collectPayload(scope));
        if (!result?.ok) {
          const message = result?.error || '保存失败';
          setInlineError(errorEl, message);
          toast(`保存失败：${message}`);
          return;
        }
        state.openEnv.add(id);
        await refresh();
        toast('已保存节点与浏览器环境；下次打开该账号窗口生效');
      } catch (error) {
        const message = error?.message || String(error);
        setInlineError(errorEl, message);
        toast(`保存失败：${message}`);
      } finally {
        target.disabled = false;
      }
      return;
    }
    if (target.dataset.open) {
      const result = await api.open(target.dataset.open);
      if (!result?.ok) {
        toast(`无法打开该账号窗口：${result?.error || '未知原因'}`);
        await refresh();
      }
      return;
    }
    if (target.dataset.moveUp || target.dataset.moveDown) {
      const id = target.dataset.moveUp || target.dataset.moveDown;
      const move = target.dataset.moveUp ? 'up' : 'down';
      target.disabled = true;
      try {
        const result = await api.moveAccount(id, move);
        if (result && result.ok === false) {
          toast(`移动失败：${result.error || '未知原因'}`);
        } else {
          await refresh();
          toast(move === 'up' ? '已上移' : '已下移');
        }
      } catch (error) {
        toast(`移动失败：${error?.message || error}`);
      } finally {
        target.disabled = false;
      }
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

  listEl.addEventListener('toggle', (event) => {
    const details = event.target;
    if (!(details instanceof HTMLDetailsElement) || !details.matches('details[data-env-panel]')) return;
    const id = details.dataset.envPanel;
    if (!id) return;
    if (details.open) state.openEnv.add(id);
    else state.openEnv.delete(id);
  }, true);

  listEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.matches?.('[data-env-paste-input]')) {
      event.preventDefault();
      void applyPastedNode(scopeOf(event.target));
      return;
    }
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
  newEnvFields.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.matches?.('[data-env-paste-input]')) {
      event.preventDefault();
      void applyPastedNode(scopeOf(event.target));
    }
  });

  api.onChanged(() => { void refresh(); });
  api.onOpenError?.((payload) => {
    const account = state.accounts.find((item) => item.id === payload?.accountId);
    toast(`账号「${account?.alias || 'Muse'}」打开失败：${payload?.error || '未知原因'}`);
    void refresh();
  });
  void refresh().catch((error) => {
    toast(`读取账号列表失败：${error?.message || error}`);
  });
})();
