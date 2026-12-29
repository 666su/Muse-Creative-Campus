// Account manager UI (Electron renderer, context-isolated; all actions go
// through window.campusAccounts -> IPC -> main process).
(function () {
  const api = window.campusAccounts;
  const ui = window.CampusUi || { isEnglish: false, t: (zh) => zh, applyStaticI18n() {} };
  const T = (zh, en) => ui.t(zh, en);
  const listEl = document.getElementById('list');
  const toastEl = document.getElementById('toast');
  const aliasInput = document.getElementById('new-alias');
  const addBtn = document.getElementById('add-account');
  const openCampusBtn = document.getElementById('open-campus');
  const accountCountEl = document.getElementById('account-count');
  const searchInput = document.getElementById('account-search');
  const newAccountPanel = document.getElementById('new-account-panel');
  const toggleNewAccountBtn = document.getElementById('toggle-new-account');
  const newEnvFields = document.getElementById('new-env-fields');
  const addErrorEl = document.getElementById('add-error');
  let state = {
    accounts: [],
    editingId: null,
    detailId: null,
    query: '',
    runtime: new Map(),
    options: null,
    openEnv: new Set(),
  };

  const STATIC_EN = {
    title: 'Account Manager · Muse Creative Campus',
    heading: 'Muse Account Manager',
    openCampus: 'Open 3D Campus',
    searchPlaceholder: 'Search account names',
    searchAria: 'Search account names',
    toggleNewAccount: '＋ Add account',
    newAliasPlaceholder: 'Account name, e.g. demo-muse-account',
    addAccount: '＋ Add & sign in to Muse',
    envSummaryTitle: 'Node & browser environment (new account)',
    envSummaryNote: 'Configure first; the login window opens only after saving',
    newAccountHint: 'Fill in the node and browser environment for the new account before clicking "Add & sign in to Muse". If configuration or application fails, an actionable reason is shown and no login window opens and no silent direct connection is made. The account UUID binds campus members; clicking "Chat" on a member in the campus opens the matching account\'s cloud chat page here.',
  };
  ui.applyStaticI18n(STATIC_EN);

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
    if (network.mode === 'direct') return T('直连', 'Direct');
    if (network.mode === 'fixed') {
      return account.nodeLabel
        ? T(`固定节点 ${account.nodeLabel}`, `Fixed node ${account.nodeLabel}`)
        : T('固定节点（配置无效）', 'Fixed node (invalid config)');
    }
    return T('默认', 'Default');
  }

  function timezoneLabel(account) {
    return account?.timezone ? account.timezone : T('跟随系统', 'System default');
  }

  function envSummary(account) {
    const env = account.environment || {};
    return T(
      `${networkLabel(account)} · 时区 ${timezoneLabel(account)} · 语言 ${env.locale || '—'} · ${env.screen ? `${env.screen.width}×${env.screen.height}` : '—'}`,
      `${networkLabel(account)} · Timezone ${timezoneLabel(account)} · Language ${env.locale || '—'} · ${env.screen ? `${env.screen.width}×${env.screen.height}` : '—'}`,
    );
  }

  function runtimeFor(account) {
    return state.runtime?.get?.(account.id) || null;
  }

  function accountStatus(account) {
    const runtime = runtimeFor(account);
    const error = account.lastError || runtime?.lastError;
    if (error) {
      return {
        kind: 'error',
        label: T('打开失败', 'Open failed'),
        title: T(`打开失败：${error}`, `Failed to open: ${error}`),
      };
    }
    if (runtime?.open) {
      return {
        kind: 'open',
        label: T('窗口已打开', 'Window open'),
        title: T('云端窗口当前已打开；点击配置环境', 'Cloud window is currently open; click to configure its environment'),
      };
    }
    return {
      kind: 'closed',
      label: T('未打开', 'Not open'),
      title: T('云端窗口当前未打开；点击配置环境', 'Cloud window is currently closed; click to configure its environment'),
    };
  }

  function updateAccountCount(shown = state.accounts.length) {
    if (!accountCountEl) return;
    const total = state.accounts.length;
    if (!total) {
      accountCountEl.textContent = T('共 0 个账号', '0 accounts');
      return;
    }
    const open = state.accounts.filter((account) => runtimeFor(account)?.open).length;
    const query = state.query.trim();
    const base = query
      ? T(`显示 ${shown} / 共 ${total} 个账号`, `Showing ${shown} of ${total} accounts`)
      : T(`共 ${total} 个账号`, `${total} accounts`);
    accountCountEl.textContent = `${base}${open ? T(` · ${open} 个窗口已打开`, ` · ${open} open`) : ''}`;
  }

  function accountTileMarkup(account) {
    const status = accountStatus(account);
    return `<button type="button" class="account-tile${status.kind === 'error' ? ' has-error' : ''}" data-account-config="${esc(account.id)}" title="${esc(status.title)}" aria-label="${esc(T(`配置账号 ${account.alias} 的节点与浏览器环境`, `Configure node & browser environment for ${account.alias}`))}">
      <span class="tile-name">${esc(account.alias)}</span>
      <span class="tile-status" data-kind="${status.kind}"><i aria-hidden="true"></i>${esc(status.label)}</span>
    </button>`;
  }

  function accountDetailMarkup(account) {
    const editing = state.editingId === account.id;
    const index = state.accounts.findIndex((item) => item.id === account.id);
    const isFirst = index <= 0;
    const isLast = index < 0 || index === state.accounts.length - 1;
    const runtime = runtimeFor(account);
    const lastErrorText = account.lastError || runtime?.lastError;
    const lastError = lastErrorText
      ? `<div class="last-error" data-account-last-error>${esc(T(`上次打开失败：${lastErrorText}`, `Last open failed: ${lastErrorText}`))}</div>`
      : '';
    return `<div class="detail-overlay" data-detail-overlay>
      <aside class="detail-panel" role="dialog" aria-modal="true" aria-label="${esc(T(`账号环境配置：${account.alias}`, `Account environment settings: ${account.alias}`))}">
        <div class="detail-head">
          <div>
            <div class="detail-eyebrow">${esc(T('账号环境配置', 'Account environment'))}</div>
            <h2>${esc(account.alias)}</h2>
            <div class="meta">${esc(envSummary(account))}</div>
          </div>
          <button type="button" class="detail-close" data-detail-close aria-label="${esc(T('关闭配置', 'Close settings'))}">×</button>
        </div>
        <div class="card detail-card">
          ${lastError}
          ${editing
            ? `<div class="rename-row">
                <input type="text" maxlength="60" data-rename-input="${esc(account.id)}" value="${esc(account.alias)}" />
                <button type="button" class="primary" data-rename-save="${esc(account.id)}">${esc(T('保存', 'Save'))}</button>
                <button type="button" data-rename-cancel>${esc(T('取消', 'Cancel'))}</button>
              </div>`
            : ''}
          <div class="uuid-row">
            <span class="meta">${esc(T('账号 UUID', 'Account UUID'))}</span>
            <code>${esc(account.id)}</code>
            <button type="button" data-copy="${esc(account.id)}">${esc(T('复制 UUID', 'Copy UUID'))}</button>
          </div>
          <div class="env-form" data-env-form="${esc(account.id)}">
            ${envFormMarkup(account)}
            ${envReadoutMarkup(account)}
            <div class="env-actions">
              <button type="button" class="primary" data-env-save="${esc(account.id)}">${esc(T('保存节点与环境', 'Save node & environment'))}</button>
              <span class="hint-small">${esc(T('保存后对目标账号下次打开生效（不影响已打开窗口）', 'Takes effect the next time this account window opens (open windows are unaffected)'))}</span>
            </div>
            <div class="form-error" data-env-error hidden></div>
          </div>
          <div class="actions">
            <button type="button" class="primary" data-open="${esc(account.id)}">${esc(T('打开云端对话页', 'Open cloud chat page'))}</button>
            <button type="button" data-move-up="${esc(account.id)}" title="${esc(T('上移一位', 'Move up one'))}" ${isFirst ? 'disabled' : ''}>↑ ${esc(T('上移', 'Up'))}</button>
            <button type="button" data-move-down="${esc(account.id)}" title="${esc(T('下移一位', 'Move down one'))}" ${isLast ? 'disabled' : ''}>↓ ${esc(T('下移', 'Down'))}</button>
            <button type="button" data-rename="${esc(account.id)}">${esc(T('重命名', 'Rename'))}</button>
            <button type="button" class="danger" data-remove="${esc(account.id)}">${esc(T('删除', 'Delete'))}</button>
          </div>
          <p class="hint-small">${esc(T('关闭配置后可点击其他账号卡片；这里保存的是窗口下次打开时使用的节点与浏览器环境。', 'Close this panel to pick another account card; these node and browser environment settings are used the next time the window opens.'))}</p>
        </div>
      </aside>
    </div>`;
  }

  function optionsSelect(items, selected, emptyLabel = null) {
    const opts = [];
    if (emptyLabel !== null) {
      opts.push(`<option value="" ${selected === '' ? 'selected' : ''}>${esc(emptyLabel)}</option>`);
    }
    for (const item of items || []) {
      const value = typeof item === 'string' ? item : item.value;
      const rawLabel = typeof item === 'string' ? item : item.label;
      const label = typeof rawLabel === 'string' ? rawLabel : value;
      opts.push(`<option value="${esc(value)}" ${String(selected) === String(value) ? 'selected' : ''}>${esc(label)}</option>`);
    }
    return opts.join('');
  }

  const TIMEZONE_EN = {
    '': 'System default',
    'America/New_York': 'New York',
    'America/Los_Angeles': 'Los Angeles',
    'Europe/London': 'London',
    'Asia/Tokyo': 'Tokyo',
    'Asia/Singapore': 'Singapore',
    'Asia/Shanghai': 'Shanghai',
    'UTC': 'UTC',
  };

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
      ? T(`测试探测服务配置无效：${proxyTest.error}`, `Test echo service config invalid: ${proxyTest.error}`)
      : T(
        `将经当前草稿固定节点访问 ${testService} 获取出口 IP；仅点击测试时请求，不保存设置，也不会改用直连。`,
        `Requests ${testService} through the current draft fixed node to read the exit IP; only runs when you click Test, does not save settings and never falls back to a direct connection.`,
      );
    const timezone = account?.timezone || '';
    const browser = account?.browser || {};
    const localeValue = browser.localeAuto === false ? browser.locale : 'auto';
    const screenValue = browser.screenMode === 'fixed' && browser.screen
      ? `${browser.screen.width}x${browser.screen.height}`
      : 'auto';
    const timezonePresets = options.timezones || [];
    const hasTimezonePreset = timezonePresets.some((item) => item.value === timezone);
    const localeItems = (options.locales || []).map((item) => ({
      value: item.value,
      label: ui.isEnglish
        ? (item.value === 'auto' ? T('自动（按所选时区）', 'Auto (from selected timezone)') : (item.label || item.value))
        : item.label,
    }));
    if (localeValue !== 'auto' && !localeItems.some((item) => item.value === localeValue)) {
      localeItems.push({ label: localeValue, value: localeValue });
    }
    const screenItems = [{
      label: T('自动（按账号 UUID 稳定生成，同叠号预设）', 'Auto (stable from account UUID, same preset as the legacy app)'),
      value: 'auto',
    }];
    for (const preset of options.screens || []) {
      screenItems.push({
        label: T(
          `${preset.width}×${preset.height}（可用高 ${preset.availHeight}，稳定）`,
          `${preset.width}×${preset.height} (usable height ${preset.availHeight}, stable)`,
        ),
        value: preset.id || `${preset.width}x${preset.height}`,
      });
    }
    const screenSelected = screenItems.some((item) => item.value === screenValue) ? screenValue : 'auto';
    const protocolLabels = {
      auto: T('自动（按延迟选最低）', 'Auto (lowest latency)'),
      http: 'HTTP',
      https: 'HTTPS',
      socks5: 'SOCKS5',
    };
    const protocolItems = (options.protocols || ['auto', 'http', 'https', 'socks5']).map((value) => ({
      value,
      label: protocolLabels[value] || value,
    }));
    const presetOptions = timezonePresets.length
      ? timezonePresets.map((item) => {
        const label = ui.isEnglish
          ? (TIMEZONE_EN[item.value] ?? item.value ?? item.label)
          : item.label;
        return `<option value="${esc(item.value)}" ${hasTimezonePreset && item.value === timezone ? 'selected' : ''}>${esc(label)}${item.value ? ` · ${esc(item.value)}` : ''}</option>`;
      }).join('')
      : `<option value="">${esc(T('跟随系统', 'System default'))}</option>`;
    const nodeWarning = mode === 'fixed' && network.broken
      ? `<div class="last-error">${esc(T('已保存的固定节点配置无效或缺失。请重新填写协议、主机和端口，或明确切换为默认/直连；打开窗口时不会静默直连。', 'The saved fixed-node configuration is invalid or missing. Re-enter protocol, host and port, or explicitly switch to Default/Direct; opening the window never silently falls back to a direct connection.'))}</div>`
      : '';
    const authHint = hasAuth
      ? `<p class="hint-small">${esc(T('该账号已有加密保存的代理认证（界面不回显）。用户名/密码留空表示保持；填写任意一项将替换认证；勾选下方复选框可清除认证。', 'This account already has encrypted proxy credentials saved (never echoed in the UI). Leave username/password empty to keep them; filling either one replaces the credentials; tick the checkbox below to clear them.'))}</p>`
      : '';
    return `
      <div class="env-grid">
        <label class="field">
          <span>${esc(T('网络方式', 'Network mode'))}</span>
          <select data-env-mode>
            <option value="default" ${mode === 'default' ? 'selected' : ''}>${esc(T('默认（跟随系统代理）', 'Default (follow system proxy)'))}</option>
            <option value="direct" ${mode === 'direct' ? 'selected' : ''}>${esc(T('直连（绕过系统代理）', 'Direct (bypass system proxy)'))}</option>
            <option value="fixed" ${mode === 'fixed' ? 'selected' : ''}>${esc(T('固定节点（不可用时不会直连）', 'Fixed node (never falls back to direct)'))}</option>
          </select>
        </label>
        <label class="field">
          <span>${esc(T('语言', 'Language'))}</span>
          <select data-env-locale>${optionsSelect(localeItems, localeValue)}</select>
        </label>
        <label class="field">
          <span>${esc(T('IANA 时区', 'IANA timezone'))}</span>
          <div class="inline-inputs">
            <select data-env-timezone-preset aria-label="${esc(T('时区预设', 'Timezone preset'))}">${presetOptions}</select>
            <input type="text" data-env-timezone maxlength="64" placeholder="${esc(T('留空跟随系统，例如 Asia/Tokyo', 'Empty = system default, e.g. Asia/Tokyo'))}" value="${esc(timezone)}" autocomplete="off" spellcheck="false" />
          </div>
        </label>
        <label class="field">
          <span>${esc(T('显示尺寸', 'Screen size'))}</span>
          <select data-env-screen>${optionsSelect(screenItems, screenSelected)}</select>
        </label>
      </div>
      ${nodeWarning}
      <div class="env-node-fields" ${mode === 'fixed' ? '' : 'hidden'} data-env-has-auth="${hasAuth ? '1' : '0'}" data-env-saved-node="${esc(savedNode ? JSON.stringify(savedNode) : '')}">
        <div class="paste-row">
          <label class="field paste-field">
            <span>${esc(T('粘贴节点地址', 'Paste node address'))}</span>
            <input type="text" data-env-paste-input maxlength="4096" placeholder="${esc(T('http(s)://[user:pass@]host:port、socks5://…，或 IP / host:port', 'http(s)://[user:pass@]host:port, socks5://…, or IP / host:port'))}" autocomplete="off" spellcheck="false" />
          </label>
          <button type="button" data-env-paste-parse>${esc(T('识别并填入', 'Parse & fill'))}</button>
        </div>
        <div class="hint-small paste-status" data-env-paste-status hidden></div>
        <div class="env-grid node-grid">
          <label class="field">
            <span>${esc(T('协议', 'Protocol'))}</span>
            <select data-env-protocol>${optionsSelect(protocolItems, node.protocol || 'auto')}</select>
          </label>
          <label class="field">
            <span>${esc(T('主机', 'Host'))}</span>
            <input type="text" data-env-host maxlength="253" placeholder="${esc(T('IP 或域名', 'IP or domain'))}" value="${esc(node.host || '')}" autocomplete="off" spellcheck="false" />
          </label>
          <label class="field">
            <span>${esc(T('端口', 'Port'))}</span>
            <input type="number" data-env-port min="1" max="65535" placeholder="8080" value="${node.port ? esc(node.port) : ''}" />
          </label>
          <label class="field">
            <span>${esc(T(`用户名${hasAuth ? '（留空保持）' : ''}`, `Username${hasAuth ? ' (leave empty to keep)' : ''}`))}</span>
            <input type="text" data-env-username maxlength="255" placeholder="${esc(hasAuth ? T('已保存，不回显', 'Saved, not echoed') : T('可选', 'Optional'))}" autocomplete="off" />
          </label>
          <label class="field">
            <span>${esc(T(`密码${hasAuth ? '（留空保持）' : ''}`, `Password${hasAuth ? ' (leave empty to keep)' : ''}`))}</span>
            <input type="password" data-env-password maxlength="512" placeholder="${esc(hasAuth ? T('已保存，不回显', 'Saved, not echoed') : T('可选', 'Optional'))}" autocomplete="new-password" />
          </label>
        </div>
        <label class="check-row" data-clear-auth-row ${hasAuth ? '' : 'hidden'}>
          <input type="checkbox" data-env-clear-auth />
          ${esc(T('清除已保存的代理认证（改用无认证节点）', 'Clear saved proxy credentials (use a node without auth)'))}
        </label>
        ${authHint}
        <div class="env-test-row">
          <button type="button" data-env-test>${esc(T('测试连接', 'Test connection'))}</button>
          <span class="hint-small" data-env-test-hint>${esc(testHint)}</span>
        </div>
        <div class="env-test-result" data-env-test-result role="status" aria-live="polite" hidden></div>
        <p class="hint-small">${esc(T('固定节点协议支持「自动」与 HTTP / HTTPS / SOCKS5（可选用户名密码认证）：选「自动」时，测试连接和每次打开账号窗口都会探测该节点的 HTTP/HTTPS/SOCKS5 隧道并选用握手延迟最低的可用协议（10 分钟内复用最快结果），未写协议的地址默认自动。不支持 VMess / VLESS / Shadowsocks / Trojan / Hysteria2 / TUIC / AnyTLS 等订阅节点协议。固定节点不可用或认证失败时不会改用直连。代理凭据只通过本机系统安全存储加密保存，不回显、不写入 accounts.json。已保存认证只会在测试节点的协议、主机、端口与本账号已保存节点完全一致时复用；导入新节点不会自动带出旧认证。', 'Fixed-node protocols support "Auto" plus HTTP / HTTPS / SOCKS5 (optional username/password auth). With "Auto", the connection test and every account window open probe the node\'s HTTP/HTTPS/SOCKS5 tunnels and pick the available protocol with the lowest handshake latency (the fastest result is reused for 10 minutes); addresses without a scheme default to Auto. Subscription protocols such as VMess / VLESS / Shadowsocks / Trojan / Hysteria2 / TUIC / AnyTLS are not supported. When a fixed node is unavailable or authentication fails, the app never falls back to a direct connection. Proxy credentials are encrypted with the local OS secure storage only, never echoed and never written to accounts.json. Saved credentials are reused only when the tested node\'s protocol, host and port exactly match this account\'s saved node; importing a new node never carries over old credentials.'))}</p>
      </div>
      <p class="hint-small">${esc(T('时区支持 IANA 名称（留空跟随系统）；语言可选按所选时区自动映射（同叠号）或显式指定；显示尺寸「自动」按账号 UUID 稳定生成；UA 使用去掉 Electron/应用标识的真实 Chromium Chrome UA。以上为稳定 per-account 环境字段，不包含 Canvas/WebGL/Audio 噪声，不承诺完整指纹。', 'Timezones accept IANA names (empty follows the system). Language can auto-map from the selected timezone (like the legacy app) or be set explicitly. Screen size "Auto" is generated stably from the account UUID. The UA is a real Chromium Chrome UA with Electron/app tokens stripped. These are stable per-account environment fields; they do not include Canvas/WebGL/Audio noise and do not promise a full fingerprint.'))}</p>
    `;
  }

  function envReadoutMarkup(account) {
    const env = account.environment || {};
    const browser = account.browser || {};
    const screen = env.screen || browser.screen || {};
    const localeAuto = browser.localeAuto !== false;
    const screenAuto = browser.screenMode !== 'fixed';
    return `<div class="env-readout">
      <div><span>${esc(T('时区', 'Timezone'))}</span><code>${esc(env.timezone || T('跟随系统', 'System default'))}</code></div>
      <div><span>${esc(T('语言', 'Language'))}</span><code>${esc(env.locale || browser.locale || '—')}${localeAuto ? esc(T('（自动）', ' (auto)')) : ''}</code></div>
      <div><span>${esc(T('显示尺寸', 'Screen size'))}</span><code>${esc(screen.width ?? '—')}×${esc(screen.height ?? '—')}${esc(T(`（可用高 ${screen.availHeight ?? '—'}）`, ` (usable height ${screen.availHeight ?? '—'})`))}${screenAuto ? esc(T('（自动稳定）', ' (auto-stable)')) : ''}</code></div>
      <div><span>${esc(T('硬件字段', 'Hardware'))}</span><code>${esc(env.hardwareConcurrency ?? browser.hardwareConcurrency ?? '—')} ${esc(T('核', 'cores'))} / ${esc(env.deviceMemory ?? browser.deviceMemory ?? '—')} GB</code></div>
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
      if (showNotice) setTestResult(scope, T('节点草稿已修改，旧测试结果已丢弃，请重新测试连接。', 'The node draft changed; the previous test result was discarded. Test the connection again.'), 'info');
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
      setPasteStatus(scope, T('请先把节点地址粘贴到上方输入框（Ctrl+V，不会自动读取系统剪贴板）。', 'Paste the node address into the input above first (Ctrl+V; the system clipboard is never read automatically).'), 'info');
      return;
    }
    let response;
    try {
      response = await api.parseProxyNode(raw);
    } catch (error) {
      response = { ok: false, error: error?.message || T('节点地址识别失败。', 'Failed to parse the node address.') };
    }
    if (!scope.isConnected || input.value !== raw) return;
    if (!response?.ok || !response.result) {
      syncPasteInputMask(input);
      setPasteStatus(scope, response?.error || T('节点地址识别失败。', 'Failed to parse the node address.'), 'error');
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
      let message = T(
        `已识别为 ${String(parsed.node.protocol).toUpperCase()} 节点并填入主机、端口${parsed.hasCredentials ? '与认证' : ''}；仅作用于当前草稿，点击现有保存后才会持久化。`,
        `Parsed as a ${String(parsed.node.protocol).toUpperCase()} node and filled in host, port${parsed.hasCredentials ? ' and credentials' : ''}; this only affects the current draft and is persisted only after you click Save.`,
      );
      if (autoCleared) {
        message += T(
          ' 节点已变更且地址未包含认证，已勾选清除已保存的认证（仅保存后生效），如需保留请取消勾选。',
          ' The node changed and the address contains no credentials, so "clear saved credentials" was ticked (takes effect only after saving); untick it to keep them.',
        );
      } else if (!parsed.hasCredentials && hasSavedAuth && savedNode) {
        message += T(
          ' 地址未包含认证；已保存认证只会在节点完全一致时用于测试，新节点不会自动带出旧认证。',
          ' The address contains no credentials; saved credentials are used for testing only when the node matches exactly, and a new node never carries over old credentials.',
        );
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
      ? T(
        `已识别为仅地址格式并填入 ${addressLabel} 与本次输入中的认证；协议已自动选择「自动（测试/使用时会探测 HTTP/HTTPS/SOCKS5 并选延迟最低的协议）」，也可手动指定${missingPort ? '；请补全缺失端口' : ''}，不会自动测试或保存，不会切换为直连。`,
        `Parsed as an address-only format and filled in ${addressLabel} with the credentials from this input; protocol is set to "Auto (probes HTTP/HTTPS/SOCKS5 at test/use time and picks the lowest latency)" and can be set manually${missingPort ? '; please fill in the missing port' : ''}. Nothing is tested or saved automatically and it never switches to a direct connection.`,
      )
      : T(
        `已识别为仅地址：${addressLabel}；已清空草稿中的用户名/密码，协议已自动选择「自动（测试/使用时会探测 HTTP/HTTPS/SOCKS5 并选延迟最低的协议）」，也可手动指定${missingPort ? '，请补全缺失端口' : ''}，不会自动切换为直连。`,
        `Parsed as address only: ${addressLabel}; username/password in the draft were cleared and protocol is set to "Auto (probes HTTP/HTTPS/SOCKS5 at test/use time and picks the lowest latency)" and can be set manually${missingPort ? '; please fill in the missing port' : ''}. It never switches to a direct connection automatically.`,
      );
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
    setTestResult(scope, T('正在测试当前草稿节点（不保存设置，也不会改用直连）…', 'Testing the current draft node (does not save settings and never falls back to direct)…'), 'info');
    let result;
    try {
      result = await api.testConnection(collectTestPayload(scope));
    } catch (error) {
      result = { ok: false, error: error?.message || T('测试请求失败。', 'Test request failed.') };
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
          ? T(
            `自动选择协议：${proto}（握手延迟 ${result.autoProtocol.latencyMs} ms${result.autoProtocol.cached ? '，缓存' : ''}） · `,
            `Auto-selected protocol: ${proto} (handshake latency ${result.autoProtocol.latencyMs} ms${result.autoProtocol.cached ? ', cached' : ''}) · `,
          )
          : T(`自动选择协议：${proto}（探测回退） · `, `Auto-selected protocol: ${proto} (probe fallback) · `);
      }
      setTestResult(scope, T(
        `${auto}实际出口 IP：${result.exitIp} · 延迟 ${result.latencyMs} ms${note}`,
        `${auto}Exit IP: ${result.exitIp} · Latency ${result.latencyMs} ms${note}`,
      ), 'ok');
    } else {
      const note = result?.authNote ? ` ${result.authNote}` : '';
      setTestResult(scope, T(
        `测试失败：${result?.error || '未知错误'}${note}`,
        `Test failed: ${result?.error || 'unknown error'}${note}`,
      ), 'error');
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
    const query = state.query.trim().toLowerCase();
    const filtered = query
      ? state.accounts.filter((account) => String(account.alias || '').toLowerCase().includes(query))
      : state.accounts;
    if (state.detailId && !state.accounts.some((account) => account.id === state.detailId)) state.detailId = null;
    if (state.editingId && !state.accounts.some((account) => account.id === state.editingId)) state.editingId = null;
    updateAccountCount(filtered.length);
    if (!state.accounts.length) {
      listEl.innerHTML = `<div class="empty">${esc(T('还没有 Muse 账号。', 'No Muse accounts yet.'))}<br />${esc(T('在上方填写名称与「节点与浏览器环境」后点「新增并登录 Muse」，会打开 muse.ai 登录窗口。', 'Fill in the name and "Node & browser environment" above, then click "Add & sign in to Muse" to open the muse.ai login window.'))}</div>`;
      return;
    }
    const detail = state.detailId
      ? state.accounts.find((account) => account.id === state.detailId)
      : null;
    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty">${esc(T(`没有匹配「${state.query.trim()}」的账号。`, `No accounts match "${state.query.trim()}".`))}<br />${esc(T('清空搜索或换个关键词。', 'Clear the search or try another keyword.'))}</div>${detail ? accountDetailMarkup(detail) : ''}`;
      return;
    }
    listEl.innerHTML = `<div class="account-grid">${filtered.map(accountTileMarkup).join('')}</div>${detail ? accountDetailMarkup(detail) : ''}`;
    if (state.editingId) {
      const input = listEl.querySelector(`[data-rename-input="${CSS.escape(state.editingId)}"]`);
      if (input) { input.focus(); input.select(); }
    }
  }

  async function refresh() {
    const listed = await api.list();
    let runtime = [];
    if (typeof api.runtimeStatus === 'function') {
      try {
        runtime = await api.runtimeStatus();
      } catch {
        runtime = [];
      }
    }
    state.accounts = listed?.accounts || [];
    state.runtime = new Map((Array.isArray(runtime) ? runtime : []).map((item) => [item.accountId, item]));
    if (listed?.options) state.options = listed.options;
    renderNewEnv();
    render();
  }

  function collectPayload(scope) {
    if (!scope) throw new Error(T('找不到环境配置表单', 'Environment configuration form not found'));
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
        const message = result?.error || T('新增账号失败', 'Failed to add account');
        setInlineError(addErrorEl, message);
        toast(T(`新增失败：${message}`, `Add failed: ${message}`));
        return;
      }
      aliasInput.value = '';
      if (newAccountPanel) {
        newAccountPanel.hidden = true;
        toggleNewAccountBtn?.setAttribute('aria-expanded', 'false');
      }
      await refresh();
      toast(T(
        `已新增账号「${result.account?.alias || alias}」，已按配置打开 Muse 登录窗口`,
        `Added account "${result.account?.alias || alias}"; the Muse login window was opened with the configured settings`,
      ));
    } catch (error) {
      const message = error?.message || String(error);
      setInlineError(addErrorEl, message);
      toast(T(`新增失败：${message}`, `Add failed: ${message}`));
    } finally {
      addBtn.disabled = false;
    }
  });

  aliasInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') addBtn.click();
  });

  openCampusBtn.addEventListener('click', () => api.openCampus());
  toggleNewAccountBtn?.addEventListener('click', () => {
    if (!newAccountPanel) return;
    const open = newAccountPanel.hidden;
    newAccountPanel.hidden = !open;
    toggleNewAccountBtn.setAttribute('aria-expanded', String(open));
    if (open) aliasInput?.focus();
  });
  searchInput?.addEventListener('input', () => {
    state.query = searchInput.value || '';
    render();
  });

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
    if (target.dataset.accountConfig) {
      state.detailId = target.dataset.accountConfig;
      state.editingId = null;
      render();
      const close = listEl.querySelector('[data-detail-close]');
      if (close instanceof HTMLElement) close.focus();
      return;
    }
    if (target.dataset.detailClose !== undefined) {
      state.detailId = null;
      state.editingId = null;
      render();
      return;
    }
    if (target.dataset.copy) {
      try {
        await navigator.clipboard.writeText(target.dataset.copy);
        toast(T('已复制账号 UUID', 'Account UUID copied'));
      } catch {
        toast(T('复制失败，请手动选择文本复制', 'Copy failed; select the text and copy it manually'));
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
          const message = result?.error || T('保存失败', 'Save failed');
          setInlineError(errorEl, message);
          toast(T(`保存失败：${message}`, `Save failed: ${message}`));
          return;
        }
        state.openEnv.add(id);
        await refresh();
        toast(T('已保存节点与浏览器环境；下次打开该账号窗口生效', 'Node and browser environment saved; takes effect the next time this account window opens'));
      } catch (error) {
        const message = error?.message || String(error);
        setInlineError(errorEl, message);
        toast(T(`保存失败：${message}`, `Save failed: ${message}`));
      } finally {
        target.disabled = false;
      }
      return;
    }
    if (target.dataset.open) {
      const result = await api.open(target.dataset.open);
      if (!result?.ok) {
        toast(T(`无法打开该账号窗口：${result?.error || '未知原因'}`, `Cannot open this account window: ${result?.error || 'unknown reason'}`));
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
          toast(T(`移动失败：${result.error || '未知原因'}`, `Move failed: ${result.error || 'unknown reason'}`));
        } else {
          await refresh();
          toast(move === 'up' ? T('已上移', 'Moved up') : T('已下移', 'Moved down'));
        }
      } catch (error) {
        toast(T(`移动失败：${error?.message || error}`, `Move failed: ${error?.message || error}`));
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
      if (!alias) { toast(T('名称不能为空', 'Name cannot be empty')); return; }
      try {
        await api.rename(id, alias);
        state.editingId = null;
        await refresh();
        toast(T('已重命名', 'Renamed'));
      } catch (error) {
        toast(T(`重命名失败：${error?.message || error}`, `Rename failed: ${error?.message || error}`));
      }
      return;
    }
    if (target.dataset.remove) {
      const id = target.dataset.remove;
      const result = await api.remove(id);
      if (result?.ok) {
        if (state.detailId === id) {
          state.detailId = null;
          state.editingId = null;
        }
        await refresh();
        toast(T('已删除账号及其本机会话数据', 'Account and its local session data were deleted'));
      }
    }
  });

  listEl.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    if (!event.target.matches('[data-detail-overlay]')) return;
    state.detailId = null;
    state.editingId = null;
    render();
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

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !state.detailId) return;
    if (event.target instanceof Element && event.target.matches('[data-rename-input]')) return;
    state.detailId = null;
    state.editingId = null;
    render();
  });

  api.onChanged(() => { void refresh(); });
  api.onOpenError?.((payload) => {
    const account = state.accounts.find((item) => item.id === payload?.accountId);
    toast(T(
      `账号「${account?.alias || 'Muse'}」打开失败：${payload?.error || '未知原因'}`,
      `Failed to open account "${account?.alias || 'Muse'}": ${payload?.error || 'unknown reason'}`,
    ));
    void refresh();
  });
  void refresh().catch((error) => {
    toast(T(`读取账号列表失败：${error?.message || error}`, `Failed to read the account list: ${error?.message || error}`));
  });
})();
