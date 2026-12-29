/**
 * Desktop-only admin console + local borrow panel for the shared account
 * station page.
 *
 * This module never talks to the network directly and never sees the admin
 * token, operator member token, station token file, proxy URL or account
 * secret. Every privileged action goes through window.campusDesktop.station
 * (the Electron preload bridge); the main process performs the loopback API
 * call and returns only sanitized results. In a normal browser the bridge is
 * absent and the page stays read-only.
 */

const T = (zh, en) => (
  typeof window !== 'undefined' && window.CampusUi && typeof window.CampusUi.t === 'function'
    ? window.CampusUi.t(zh, en)
    : zh
);

const POLL_MS = 3000;

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const SERVICE_LABELS = Object.freeze({ google: 'Google', microsoft: 'Microsoft', github: 'GitHub' });

export function serviceLabel(service) {
  return SERVICE_LABELS[service] || String(service || '');
}

export function stationStatusView(station) {
  const status = station?.status;
  if (status === 'active') {
    if (station.heartbeatFresh) {
      return { label: T('已激活 · 可用', 'Active · assignable'), tone: 'ok' };
    }
    return { label: T('已激活 · 心跳过期', 'Active · heartbeat stale'), tone: 'warn' };
  }
  if (status === 'blocked') return { label: T('已阻断 · 出口 IP 不匹配', 'Blocked · egress IP mismatch'), tone: 'danger' };
  if (status === 'disabled') return { label: T('已停用', 'Disabled'), tone: 'muted' };
  if (status === 'unconfigured') return { label: T('待校验', 'Awaiting verification'), tone: 'muted' };
  return { label: String(status || T('未知', 'Unknown')), tone: 'muted' };
}

const RUNNER_EVENT_LABELS = Object.freeze({
  'relay.listening': ['固定出口中继已启动', 'Pinned egress relay started'],
  'heartbeat.ok': ['出口 IP 校验通过，心跳已上报', 'Egress IP verified; heartbeat sent'],
  'heartbeat.failed': ['心跳失败，稍后重试', 'Heartbeat failed; retrying'],
  'ip.mismatch': ['实测出口 IP 与固定 IP 不一致，已停止', 'Observed egress IP differs from expected; halted'],
  'ip.verify_failed': ['出口 IP 校验失败，未发送心跳', 'Egress IP check failed; heartbeat skipped'],
  'browser.started': ['号机浏览器已启动', 'Station browser started'],
  'browser.closed': ['号机浏览器已关闭', 'Station browser closed'],
  'session.poll_failed': ['号机会话轮询失败', 'Station session poll failed'],
  'runner.exiting': ['号机进程退出', 'Runner exiting'],
  'runner.start_failed': ['号机进程启动失败', 'Runner failed to start'],
});

export function runnerEventLabel(event) {
  if (!event || !event.event) return '';
  const known = RUNNER_EVENT_LABELS[event.event];
  const base = known ? T(known[0], known[1]) : event.event;
  const detail = [event.code, event.reason, event.message].filter(Boolean).join(' · ');
  return detail ? `${base}（${detail}）` : base;
}

export function runnerStatusView(runner) {
  if (!runner) return { label: T('未运行', 'Not running'), tone: 'muted' };
  if (runner.running) {
    return { label: `${T('运行中', 'Running')}${runner.pid ? ` · PID ${runner.pid}` : ''}`, tone: 'ok' };
  }
  if (runner.error) return { label: runner.error, tone: 'danger' };
  if (runner.exitCode !== null && runner.exitCode !== undefined) {
    return { label: `${T('已退出', 'Exited')} · ${T('退出码', 'exit code')} ${runner.exitCode}`, tone: 'warn' };
  }
  return { label: T('未运行', 'Not running'), tone: 'muted' };
}

function relativeTime(value) {
  if (!value) return T('从未', 'Never');
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return T('未知', 'Unknown');
  const diff = Date.now() - time;
  if (diff < 0) return T('刚刚', 'just now');
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return T(`${sec} 秒前`, `${sec}s ago`);
  const min = Math.floor(sec / 60);
  if (min < 60) return T(`${min} 分钟前`, `${min}m ago`);
  const hour = Math.floor(min / 60);
  if (hour < 24) return T(`${hour} 小时前`, `${hour}h ago`);
  return formatLocal(value);
}

function formatLocal(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function countdown(expiresAt) {
  const time = new Date(expiresAt).getTime();
  if (!Number.isFinite(time)) return '';
  const left = Math.max(0, time - Date.now());
  const totalSec = Math.floor(left / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

function chip(label, tone) {
  return `<span class="cas-chip cas-chip--${escapeHtml(tone || 'muted')}">${escapeHtml(label)}</span>`;
}

// ---------------------------------------------------------------------------
// Renderers (pure: state -> HTML string). All server strings are escaped.
// ---------------------------------------------------------------------------

export function renderBorrowPanelHtml(borrow) {
  if (!borrow) return `<p class="cas-admin-muted">${T('正在读取本机借用状态…', 'Reading local borrow status…')}</p>`;
  if (borrow.ok === false) {
    return `<p class="cas-admin-error">${escapeHtml(borrow.error || T('读取借用状态失败', 'Failed to read borrow status'))}</p>`;
  }
  const lease = borrow.lease;
  const waiting = Array.isArray(borrow.waitingTickets) ? borrow.waitingTickets : [];
  const parts = [];
  if (lease) {
    const runner = lease.runner || null;
    const session = runner?.session || null;
    const browserLine = session?.cdpEndpoint
      ? T(`号机浏览器已启动（CDP ${session.cdpEndpoint}）`, `Station browser running (CDP ${session.cdpEndpoint})`)
      : runner?.running
        ? T('号机进程运行中，等待浏览器会话就绪…', 'Runner is running; waiting for the browser session…')
        : T('号机进程未运行，浏览器尚未启动', 'Runner is not running; browser not started yet');
    parts.push(`
      <article class="cas-borrow-card cas-borrow-card--active">
        <div class="cas-borrow-head">
          <strong>${T('正在使用', 'In use')}：${escapeHtml(serviceLabel(lease.station?.service))}</strong>
          ${chip(T('使用中', 'Active'), 'ok')}
        </div>
        <p>${T('号机', 'Station')}：${escapeHtml(lease.station?.label || lease.station?.id || '—')} · ${T('用途', 'Purpose')}：${escapeHtml(lease.purpose || '')}</p>
        <p>${T('租约到期', 'Lease expires')}：${escapeHtml(formatLocal(lease.expiresAt))}（${T('剩余', 'left')} ${escapeHtml(countdown(lease.expiresAt))}）</p>
        <p class="cas-borrow-browser">${escapeHtml(browserLine)}</p>
        <div class="cas-actions">
          <button type="button" class="cas-btn" data-admin-action="renew" data-id="${escapeHtml(lease.id)}">${T('续租 10 分钟', 'Renew +10 min')}</button>
          <button type="button" class="cas-btn cas-btn--danger" data-admin-action="release" data-id="${escapeHtml(lease.id)}">${T('归还', 'Release')}</button>
        </div>
      </article>`);
  }
  if (waiting.length > 0) {
    parts.push(`<ul class="cas-waiting-list">${waiting.map((ticket) => `
      <li>
        <span>${escapeHtml(serviceLabel(ticket.service))} · ${T('排队位置', 'Queue position')} #${escapeHtml(ticket.position)}</span>
        <span class="cas-admin-muted">${escapeHtml(ticket.purpose || '')}</span>
      </li>`).join('')}</ul>
      <p class="cas-admin-muted">${T('号机空闲并完成校验后会自动分配；保持本页打开或稍后刷新即可。', 'Assigned automatically once a station is free and verified; keep this page open or refresh later.')}</p>`);
  }
  if (!lease && waiting.length === 0) {
    parts.push(`
      <form class="cas-form cas-form--inline" data-admin-form="borrow">
        <label class="cas-field"><span>${T('服务', 'Service')}</span>
          <input class="cas-input" name="service" list="cas-service-options" value="google" autocomplete="off" spellcheck="false" />
        </label>
        <label class="cas-field cas-field--grow"><span>${T('用途', 'Purpose')}</span>
          <input class="cas-input" name="purpose" value="${escapeHtml(T('本机临时使用', 'Local temporary use'))}" maxlength="500" autocomplete="off" />
        </label>
        <button type="submit" class="cas-btn cas-btn--primary">${T('借用共享账号', 'Borrow shared account')}</button>
      </form>
      <p class="cas-admin-muted">${T('借用成功后号机会启动隔离浏览器窗口；归还或到期后自动关闭（按号机配置）。首次使用请在号机浏览器中手动登录共享账号，runner 不会读取或代填账号凭据。', 'On success the station launches its isolated browser window; it closes on release/expiry according to the station configuration. On first use, sign in to the shared account manually inside the station browser; the runner never reads or types the account credential.')}</p>`);
  }
  return parts.join('');
}

function renderStationCard(station) {
  const status = stationStatusView(station);
  const runner = station.runner || null;
  const runnerView = runnerStatusView(runner);
  const config = station.configStatus || {};
  const configText = [
    config.accountSecretSet ? T('账号凭据已存', 'account secret stored') : T('账号凭据未存', 'no account secret'),
    config.proxyUrlSet ? T('静态代理已存', 'proxy stored') : T('静态代理未存', 'no proxy'),
    config.readable === false ? T('凭据库不可读', 'vault unreadable') : null,
  ].filter(Boolean).join(' · ');
  const logLine = runner?.lastEvent
    ? runnerEventLabel(runner.lastEvent)
    : (runner?.lastLine || '');
  const session = runner?.session;
  const sessionLine = session?.cdpEndpoint
    ? `${T('CDP', 'CDP')} ${session.cdpEndpoint}${session.leaseId ? ` · ${T('租约', 'lease')} ${session.leaseId}` : ''}`
    : T('无活动浏览器会话', 'No active browser session');
  const actions = [];
  if (station.status === 'disabled') {
    actions.push(`<button type="button" class="cas-btn" data-admin-action="station-enable" data-id="${escapeHtml(station.id)}">${T('启用', 'Enable')}</button>`);
  } else {
    actions.push(`<button type="button" class="cas-btn" data-admin-action="station-disable" data-id="${escapeHtml(station.id)}">${T('停用', 'Disable')}</button>`);
  }
  if (station.status !== 'disabled') {
    actions.push(`<button type="button" class="cas-btn" data-admin-action="station-reset" data-id="${escapeHtml(station.id)}">${T('重置校验', 'Reset verification')}</button>`);
  }
  actions.push(`<button type="button" class="cas-btn" data-admin-action="station-edit" data-id="${escapeHtml(station.id)}">${T('编辑', 'Edit')}</button>`);
  actions.push(`<button type="button" class="cas-btn" data-admin-action="station-rotate" data-id="${escapeHtml(station.id)}">${T('轮换令牌', 'Rotate token')}</button>`);
  if (station.status !== 'disabled' && station.status !== 'blocked') {
    actions.push(`<button type="button" class="cas-btn" data-admin-action="station-restart" data-id="${escapeHtml(station.id)}">${T('重启号机', 'Restart runner')}</button>`);
  }
  return `
    <article class="cas-admin-card" data-station-id="${escapeHtml(station.id)}">
      <div class="cas-admin-card-head">
        <div>
          <h3>${escapeHtml(station.label || station.id)}</h3>
          <p class="cas-admin-meta">${escapeHtml(serviceLabel(station.service))} · ${escapeHtml(station.accountLabel || T('未填写账号标签', 'no account label'))}</p>
        </div>
        ${chip(status.label, status.tone)}
      </div>
      <dl class="cas-admin-facts">
        <div><dt>${T('固定出口 IP', 'Fixed egress IP')}</dt><dd>${escapeHtml(station.expectedIp || '—')}</dd></div>
        <div><dt>${T('最近观测 IP', 'Observed IP')}</dt><dd>${escapeHtml(station.observedIp || '—')}</dd></div>
        <div><dt>${T('最近心跳', 'Last heartbeat')}</dt><dd>${escapeHtml(relativeTime(station.lastHeartbeatAt))}</dd></div>
        <div><dt>${T('凭据', 'Credentials')}</dt><dd>${escapeHtml(configText)}</dd></div>
        <div><dt>${T('号机进程', 'Runner process')}</dt><dd>${chip(runnerView.label, runnerView.tone)}</dd></div>
        <div><dt>${T('浏览器会话', 'Browser session')}</dt><dd>${escapeHtml(sessionLine)}</dd></div>
      </dl>
      ${logLine ? `<p class="cas-admin-log">${T('最近日志', 'Latest log')}：${escapeHtml(logLine)}</p>` : ''}
      <div class="cas-actions">${actions.join('')}</div>
    </article>`;
}

export function renderStationsHtml(data) {
  const stations = Array.isArray(data?.stations) ? data.stations : [];
  if (stations.length === 0) {
    return `<p class="cas-admin-muted">${T('还没有配置号机。点击「新增号机」录入共享账号、固定出口 IP 与静态 HTTP 代理；保存后桌面端会自动启动固定 IP 号机进程并等待出口校验。', 'No stations configured yet. Click "New station" to add the shared account, fixed egress IP and static HTTP proxy; the desktop app starts the pinned-IP runner automatically and waits for egress verification.')}</p>`;
  }
  return `<div class="cas-admin-grid">${stations.map(renderStationCard).join('')}</div>`;
}

export function renderMembersHtml(data) {
  const members = Array.isArray(data?.members) ? data.members : [];
  if (members.length === 0) {
    return `<p class="cas-admin-muted">${T('还没有成员令牌。为每个需要借用共享账号的 Muse 代理创建一个成员；成员令牌只在创建时显示一次。', 'No member tokens yet. Create one member per Muse agent that may borrow shared accounts; the member token is shown only once at creation.')}</p>`;
  }
  const rows = members.map((member) => {
    const active = member.activeLease;
    const leaseText = active
      ? `${serviceLabel(active.service)} · ${active.stationLabel || active.stationId} · ${T('至', 'until')} ${formatLocal(active.expiresAt)}`
      : T('无活动租约', 'No active lease');
    const operator = data?.operator && data.operator.memberId === member.id;
    return `
      <article class="cas-admin-card cas-admin-card--compact" data-member-id="${escapeHtml(member.id)}">
        <div class="cas-admin-card-head">
          <div>
            <h3>${escapeHtml(member.name)}${operator ? ` <span class="cas-chip cas-chip--info">${T('本机操作员', 'Local operator')}</span>` : ''}</h3>
            <p class="cas-admin-meta">${escapeHtml(member.id)} · ${escapeHtml(leaseText)}</p>
          </div>
          ${chip(member.enabled ? T('已启用', 'Enabled') : T('已停用', 'Disabled'), member.enabled ? 'ok' : 'muted')}
        </div>
        <div class="cas-actions">
          <button type="button" class="cas-btn" data-admin-action="member-toggle" data-id="${escapeHtml(member.id)}" data-enabled="${member.enabled ? 'false' : 'true'}">${member.enabled ? T('停用', 'Disable') : T('启用', 'Enable')}</button>
        </div>
      </article>`;
  }).join('');
  return `<div class="cas-admin-grid">${rows}</div>`;
}

function leaseRow(lease, { active = false } = {}) {
  const actions = active
    ? `<button type="button" class="cas-btn cas-btn--danger" data-admin-action="force-release" data-id="${escapeHtml(lease.id)}">${T('强制归还', 'Force release')}</button>`
    : '';
  return `
    <tr>
      <td>${escapeHtml(lease.memberName || lease.memberId || '—')}</td>
      <td>${escapeHtml(serviceLabel(lease.service || ''))}</td>
      <td>${escapeHtml(lease.stationLabel || lease.stationId || '—')}</td>
      <td>${escapeHtml(lease.purpose || '')}</td>
      <td>${escapeHtml(lease.state)}</td>
      <td>${escapeHtml(formatLocal(lease.expiresAt))}${active ? `<br><span class="cas-admin-muted">${T('剩余', 'left')} ${escapeHtml(countdown(lease.expiresAt))}</span>` : ''}</td>
      <td>${actions}</td>
    </tr>`;
}

export function renderQueueHtml(data) {
  const queue = Array.isArray(data?.queue) ? data.queue : [];
  const active = Array.isArray(data?.activeLeases) ? data.activeLeases : [];
  const ended = (Array.isArray(data?.leases) ? data.leases : [])
    .filter((lease) => lease.state !== 'active')
    .slice(0, 12);
  const queueHtml = queue.length === 0
    ? `<p class="cas-admin-muted">${T('当前没有排队请求。', 'No queued requests.')}</p>`
    : `<div class="cas-table-wrap"><table class="cas-table">
        <thead><tr><th>#</th><th>${T('服务', 'Service')}</th><th>${T('成员', 'Member')}</th><th>${T('用途', 'Purpose')}</th><th>${T('入队时间', 'Enqueued')}</th></tr></thead>
        <tbody>${queue.map((row) => `<tr>
          <td>${escapeHtml(row.position)}</td>
          <td>${escapeHtml(serviceLabel(row.service))}</td>
          <td>${escapeHtml(row.memberName || row.memberId || '—')}</td>
          <td>${escapeHtml(row.purpose || '')}</td>
          <td>${escapeHtml(formatLocal(row.enqueuedAt))}</td>
        </tr>`).join('')}</tbody>
      </table></div>`;
  const activeHtml = active.length === 0
    ? `<p class="cas-admin-muted">${T('当前没有活动租约。', 'No active leases.')}</p>`
    : `<div class="cas-table-wrap"><table class="cas-table">
        <thead><tr><th>${T('成员', 'Member')}</th><th>${T('服务', 'Service')}</th><th>${T('号机', 'Station')}</th><th>${T('用途', 'Purpose')}</th><th>${T('状态', 'State')}</th><th>${T('到期', 'Expires')}</th><th></th></tr></thead>
        <tbody>${active.map((lease) => leaseRow(lease, { active: true })).join('')}</tbody>
      </table></div>`;
  const endedHtml = ended.length === 0
    ? ''
    : `<details class="cas-ended-leases"><summary>${T('最近结束的租约', 'Recently ended leases')}</summary>
        <div class="cas-table-wrap"><table class="cas-table">
          <thead><tr><th>${T('成员', 'Member')}</th><th>${T('服务', 'Service')}</th><th>${T('号机', 'Station')}</th><th>${T('用途', 'Purpose')}</th><th>${T('状态', 'State')}</th><th>${T('到期', 'Expires')}</th><th></th></tr></thead>
          <tbody>${ended.map((lease) => leaseRow(lease)).join('')}</tbody>
        </table></div>
      </details>`;
  return `
    <h3 class="cas-admin-subhead">${T('排队中', 'Waiting queue')}</h3>
    ${queueHtml}
    <h3 class="cas-admin-subhead">${T('活动租约', 'Active leases')}</h3>
    ${activeHtml}
    ${endedHtml}`;
}

export function renderAuditHtml(data) {
  const entries = Array.isArray(data?.audit) ? data.audit : [];
  if (entries.length === 0) {
    return `<p class="cas-admin-muted">${T('暂无审计记录。', 'No audit entries yet.')}</p>`;
  }
  return `<div class="cas-table-wrap"><table class="cas-table">
    <thead><tr><th>${T('时间', 'Time')}</th><th>${T('动作', 'Action')}</th><th>${T('执行者', 'Actor')}</th><th>${T('目标', 'Target')}</th><th>${T('结果', 'Result')}</th></tr></thead>
    <tbody>${entries.map((entry) => `<tr>
      <td>${escapeHtml(formatLocal(entry.at))}</td>
      <td><code>${escapeHtml(entry.action)}</code></td>
      <td>${escapeHtml(entry.actor?.type || '')}${entry.actor?.id ? ` · ${escapeHtml(entry.actor.id)}` : ''}</td>
      <td>${escapeHtml(entry.target ? `${entry.target.type || ''} · ${entry.target.id || ''}` : '—')}</td>
      <td>${escapeHtml(entry.result || '')}</td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

export function renderTokenRevealHtml(tokenReveal) {
  if (!tokenReveal || !tokenReveal.token) return '';
  return `
    <div class="cas-token-reveal" role="status">
      <strong>${escapeHtml(tokenReveal.title)}</strong>
      <p>${escapeHtml(T('此令牌只显示这一次，请立即复制保存；关闭或刷新后无法再次查看（可在号机管理里轮换生成新的）。', 'This token is shown only once; copy and store it now. It cannot be viewed again after closing/refreshing (rotate to generate a new one).'))}</p>
      <div class="cas-token-row">
        <input class="cas-input cas-token-input" readonly value="${escapeHtml(tokenReveal.token)}" aria-label="${escapeHtml(T('一次性令牌', 'One-time token'))}" />
        <button type="button" class="cas-btn cas-btn--primary" data-admin-action="copy-token">${T('复制', 'Copy')}</button>
        <button type="button" class="cas-btn" data-admin-action="dismiss-token">${T('我已保存', 'Saved')}</button>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

const CONSOLE_TEMPLATE = `
<div class="cas-admin">
  <div class="cas-admin-head">
    <div>
      <p class="cas-kicker">${T('本机管理', 'Local management')}</p>
      <h2>${T('共享账号站管理控制台', 'Shared Account Station admin console')}</h2>
      <p class="cas-admin-sub">${T('仅在 Muse Creative Campus 桌面端可用。管理员令牌、本机操作员令牌与静态代理凭据只保存在主进程和系统安全存储中，不会进入页面。', 'Available only in the Muse Creative Campus desktop app. Admin/operator tokens and proxy secrets stay in the main process and OS-backed secure storage; they never enter the page.')}</p>
    </div>
    <div class="cas-admin-head-actions">
      <button type="button" class="cas-refresh" data-admin-action="refresh">${T('刷新管理数据', 'Refresh admin data')}</button>
    </div>
  </div>
  <div data-admin-notice></div>
  <div data-admin-token></div>

  <section class="cas-panel cas-admin-panel">
    <div class="cas-panel-head">
      <div><p class="cas-kicker">${T('本机借用', 'Local borrow')}</p><h2>${T('借用共享账号', 'Borrow a shared account')}</h2></div>
      <p class="cas-help">${T('以本机操作员成员身份借用；同一时间最多持有一个租约，其余请求按服务 FIFO 排队。', 'Borrow as the local operator member; at most one active lease at a time, other requests queue FIFO per service.')}</p>
    </div>
    <div data-admin-borrow></div>
  </section>

  <section class="cas-panel cas-admin-panel">
    <div class="cas-panel-head">
      <div><p class="cas-kicker">${T('号机', 'Stations')}</p><h2>${T('共享号机与固定出口 IP', 'Stations and fixed egress IPs')}</h2></div>
      <button type="button" class="cas-btn cas-btn--primary" data-admin-action="toggle-station-form">${T('新增号机', 'New station')}</button>
    </div>
    <form class="cas-form cas-admin-form" data-admin-form="station" hidden autocomplete="off">
      <div class="cas-form-grid">
        <label class="cas-field"><span>${T('号机名称', 'Station label')}</span><input class="cas-input" name="label" required maxlength="100" placeholder="${T('例如 Google 号机 1', 'e.g. Google station 1')}" /></label>
        <label class="cas-field"><span>${T('服务', 'Service')}</span><input class="cas-input" name="service" list="cas-service-options" value="google" required autocomplete="off" spellcheck="false" /></label>
        <label class="cas-field"><span>${T('账号标签', 'Account label')}</span><input class="cas-input" name="accountLabel" maxlength="200" placeholder="${T('例如 shared-google-01@example.com', 'e.g. shared-google-01@example.com')}" /></label>
        <label class="cas-field"><span>${T('固定出口 IPv4', 'Fixed egress IPv4')}</span><input class="cas-input" name="expectedIp" required placeholder="203.0.113.10" autocomplete="off" spellcheck="false" /></label>
        <label class="cas-field cas-field--wide"><span>${T('静态 HTTP 代理（含认证）', 'Static HTTP proxy (with auth)')}</span><input class="cas-input" name="proxyUrl" type="password" required placeholder="http://user:pass@host:port" autocomplete="new-password" /></label>
        <label class="cas-field cas-field--wide"><span>${T('共享账号凭据（加密保存；runner 不读取）', 'Shared account credential (encrypted; runner does not read it)')}</span><input class="cas-input" name="accountSecret" type="password" placeholder="${T('可选：密码 / 恢复码 / JSON', 'Optional: password / recovery code / JSON')}" autocomplete="new-password" /></label>
        <label class="cas-field"><span>${T('浏览器路径（可选）', 'Browser path (optional)')}</span><input class="cas-input" name="browserPath" placeholder="${T('留空自动检测 Chrome / Edge', 'Blank = auto-detect Chrome / Edge')}" autocomplete="off" /></label>
        <label class="cas-field"><span>${T('启动页（可选）', 'Initial URL (optional)')}</span><input class="cas-input" name="initialUrl" placeholder="${T('留空按服务默认登录页', 'Blank = service login page')}" autocomplete="off" /></label>
      </div>
      <p class="cas-admin-muted">${T('只支持静态 HTTP 代理（http://[user:pass@]host:port）；固定出口 IP 必须与代理实测出口一致，否则号机会停止且不会发送心跳。代理与凭据不会回显。', 'Only static HTTP proxies are supported (http://[user:pass@]host:port); the fixed egress IP must match the proxy actual exit or the runner halts without heartbeating. Proxy/credentials are never echoed back.')}</p>
      <div class="cas-actions">
        <button type="submit" class="cas-btn cas-btn--primary">${T('创建号机并启动', 'Create station and start runner')}</button>
        <button type="button" class="cas-btn" data-admin-action="cancel-station-form">${T('取消', 'Cancel')}</button>
      </div>
    </form>
    <div data-admin-stations></div>
  </section>

  <section class="cas-panel cas-admin-panel">
    <div class="cas-panel-head">
      <div><p class="cas-kicker">${T('成员', 'Members')}</p><h2>${T('Muse 成员令牌', 'Muse member tokens')}</h2></div>
      <button type="button" class="cas-btn cas-btn--primary" data-admin-action="toggle-member-form">${T('新增成员', 'New member')}</button>
    </div>
    <form class="cas-form cas-form--inline cas-admin-form" data-admin-form="member" hidden autocomplete="off">
      <label class="cas-field cas-field--grow"><span>${T('成员名称', 'Member name')}</span><input class="cas-input" name="name" required maxlength="100" placeholder="${T('例如 Muse 016', 'e.g. Muse 016')}" /></label>
      <button type="submit" class="cas-btn cas-btn--primary">${T('创建成员令牌', 'Create member token')}</button>
      <button type="button" class="cas-btn" data-admin-action="cancel-member-form">${T('取消', 'Cancel')}</button>
    </form>
    <div data-admin-members></div>
  </section>

  <section class="cas-panel cas-admin-panel" data-admin-edit-section hidden>
    <div class="cas-panel-head">
      <div><p class="cas-kicker">${T('编辑号机', 'Edit station')}</p><h2>${T('修改号机信息与浏览器设置', 'Update station details and browser settings')}</h2></div>
    </div>
    <form class="cas-form cas-admin-form" data-admin-form="station-edit" hidden autocomplete="off">
      <p class="cas-admin-muted" data-admin-edit-title></p>
      <input type="hidden" name="id" />
      <div class="cas-form-grid">
        <label class="cas-field"><span>${T('号机名称', 'Station label')}</span><input class="cas-input" name="label" required maxlength="100" /></label>
        <label class="cas-field"><span>${T('账号标签', 'Account label')}</span><input class="cas-input" name="accountLabel" maxlength="200" /></label>
        <label class="cas-field"><span>${T('固定出口 IPv4', 'Fixed egress IPv4')}</span><input class="cas-input" name="expectedIp" required autocomplete="off" spellcheck="false" /></label>
        <label class="cas-field cas-field--wide"><span>${T('新的静态 HTTP 代理（留空保持不变）', 'New static HTTP proxy (blank = keep current)')}</span><input class="cas-input" name="proxyUrl" type="password" placeholder="${T('留空保持不变；填写后替换并重启号机', 'Blank keeps the current proxy; a new value replaces it and restarts the runner')}" autocomplete="new-password" /></label>
        <label class="cas-field cas-field--wide"><span>${T('新的共享账号凭据（留空保持不变）', 'New shared account credential (blank = keep current)')}</span><input class="cas-input" name="accountSecret" type="password" placeholder="${T('留空保持不变', 'Blank keeps the current credential')}" autocomplete="new-password" /></label>
        <label class="cas-field"><span>${T('浏览器路径（留空自动检测）', 'Browser path (blank = auto-detect)')}</span><input class="cas-input" name="browserPath" autocomplete="off" /></label>
        <label class="cas-field"><span>${T('启动页（留空按服务默认）', 'Initial URL (blank = service default)')}</span><input class="cas-input" name="initialUrl" autocomplete="off" /></label>
      </div>
      <p class="cas-admin-muted">${T('修改固定出口 IP、静态代理或浏览器设置会重启本机号机进程；旧的已保存凭据不会回显。', 'Changing the fixed egress IP, static proxy or browser settings restarts the local runner; stored secrets are never echoed back.')}</p>
      <div class="cas-actions">
        <button type="submit" class="cas-btn cas-btn--primary">${T('保存修改', 'Save changes')}</button>
        <button type="button" class="cas-btn" data-admin-action="cancel-edit-form">${T('取消', 'Cancel')}</button>
      </div>
    </form>
    <div data-admin-stations></div>
  </section>

  <section class="cas-panel cas-admin-panel">
    <div class="cas-panel-head">
      <div><p class="cas-kicker">${T('队列与租约', 'Queue & leases')}</p><h2>${T('FIFO 队列 / 租约', 'FIFO queue / leases')}</h2></div>
    </div>
    <div data-admin-queue></div>
  </section>

  <details class="cas-panel cas-admin-panel cas-admin-audit">
    <summary>${T('审计日志（最近 60 条）', 'Audit log (latest 60)')}</summary>
    <div data-admin-audit></div>
  </details>
</div>
<datalist id="cas-service-options"><option value="google"></option><option value="microsoft"></option><option value="github"></option></datalist>
`;

export function mountStationAdmin({
  bridge = typeof window !== 'undefined' ? window.campusDesktop?.station : null,
  document = typeof window !== 'undefined' ? window.document : null,
  intervalMs = POLL_MS,
} = {}) {
  if (!bridge || !document) return null;
  const main = document.querySelector('.cas-main');
  if (!main) return null;
  const host = document.createElement('div');
  host.id = 'admin-console';
  host.innerHTML = CONSOLE_TEMPLATE;
  const details = main.querySelector('.cas-details-panel');
  if (details && details.parentNode === main) main.insertBefore(host, details);
  else main.appendChild(host);

  const q = (selector) => host.querySelector(selector);
  const nodes = {
    notice: q('[data-admin-notice]'),
    token: q('[data-admin-token]'),
    borrow: q('[data-admin-borrow]'),
    stations: q('[data-admin-stations]'),
    members: q('[data-admin-members]'),
    queue: q('[data-admin-queue]'),
    audit: q('[data-admin-audit]'),
    stationForm: q('[data-admin-form="station"]'),
    editForm: q('[data-admin-form="station-edit"]'),
    editSection: q('[data-admin-edit-section]'),
    memberForm: q('[data-admin-form="member"]'),
    editTitle: q('[data-admin-edit-title]'),
  };
  const state = {
    data: null,
    borrow: null,
    notice: null,
    tokenReveal: null,
    busy: false,
    timer: null,
  };

  function setNotice(tone, text) {
    state.notice = text ? { tone, text } : null;
    if (!nodes.notice) return;
    nodes.notice.innerHTML = state.notice
      ? `<div class="cas-admin-notice cas-admin-notice--${escapeHtml(state.notice.tone)}" role="status">${escapeHtml(state.notice.text)}</div>`
      : '';
  }

  function renderToken() {
    if (nodes.token) nodes.token.innerHTML = renderTokenRevealHtml(state.tokenReveal);
  }

  function renderData() {
    if (!nodes.stations) return;
    if (!state.data) {
      nodes.stations.innerHTML = `<p class="cas-admin-muted">${T('正在读取管理数据…', 'Reading admin data…')}</p>`;
      return;
    }
    if (state.data.ok === false) {
      const message = `<p class="cas-admin-error">${escapeHtml(state.data.error || T('读取管理数据失败', 'Failed to read admin data'))}</p>`;
      nodes.stations.innerHTML = message;
      nodes.members.innerHTML = message;
      nodes.queue.innerHTML = message;
      nodes.audit.innerHTML = message;
      return;
    }
    nodes.stations.innerHTML = renderStationsHtml(state.data);
    nodes.members.innerHTML = renderMembersHtml(state.data);
    nodes.queue.innerHTML = renderQueueHtml(state.data);
    nodes.audit.innerHTML = renderAuditHtml(state.data);
  }

  function renderBorrow() {
    if (nodes.borrow) nodes.borrow.innerHTML = renderBorrowPanelHtml(state.borrow);
  }

  async function refreshOverview() {
    try {
      state.data = await bridge.overview();
    } catch (error) {
      state.data = { ok: false, error: String(error?.message || error) };
    }
    renderData();
  }

  async function refreshBorrow() {
    try {
      state.borrow = await bridge.borrowStatus();
    } catch (error) {
      state.borrow = { ok: false, error: String(error?.message || error) };
    }
    renderBorrow();
  }

  async function refreshAll() {
    if (state.busy) return;
    state.busy = true;
    try {
      await Promise.all([refreshOverview(), refreshBorrow()]);
    } finally {
      state.busy = false;
    }
  }

  function handleResult(result, successText) {
    if (result?.ok) {
      setNotice('ok', successText || T('操作成功。', 'Done.'));
    } else {
      setNotice('danger', result?.error || T('操作失败。', 'Operation failed.'));
    }
  }

  async function runAction(action, payload, successText) {
    if (state.busy) return;
    state.busy = true;
    try {
      const result = await action(payload);
      handleResult(result, successText);
      if (result?.ok && (result.stationToken || result.token)) {
        state.tokenReveal = {
          title: result.stationToken
            ? T('号机令牌（已写入本机加密存储并用于自动启动号机进程）', 'Station token (stored encrypted locally and used to start the runner)')
            : T('成员令牌', 'Member token'),
          token: result.stationToken || result.token,
        };
        renderToken();
      }
    } catch (error) {
      setNotice('danger', String(error?.message || error));
    } finally {
      state.busy = false;
    }
    await refreshAll();
  }

  function stationById(id) {
    return (state.data?.stations || []).find((station) => station.id === id) || null;
  }

  host.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-admin-action]') : null;
    if (!target) return;
    const action = target.getAttribute('data-admin-action');
    const id = target.getAttribute('data-id') || '';
    if (action === 'refresh') { setNotice(null, ''); void refreshAll(); return; }
    if (action === 'toggle-station-form') {
      if (nodes.stationForm) {
        nodes.stationForm.hidden = !nodes.stationForm.hidden;
        if (!nodes.stationForm.hidden) nodes.stationForm.querySelector('input[name="label"]')?.focus();
      }
      return;
    }
    if (action === 'cancel-station-form') { if (nodes.stationForm) nodes.stationForm.hidden = true; return; }
    if (action === 'toggle-member-form') {
      if (nodes.memberForm) {
        nodes.memberForm.hidden = !nodes.memberForm.hidden;
        if (!nodes.memberForm.hidden) nodes.memberForm.querySelector('input[name="name"]')?.focus();
      }
      return;
    }
    if (action === 'cancel-member-form') { if (nodes.memberForm) nodes.memberForm.hidden = true; return; }
    if (action === 'copy-token') {
      const token = state.tokenReveal?.token || '';
      if (!token) return;
      const done = () => setNotice('ok', T('已复制到剪贴板。', 'Copied to clipboard.'));
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(token).then(done).catch(() => setNotice('danger', T('复制失败，请手动选择令牌文本。', 'Copy failed; select the token manually.')));
      } else {
        setNotice('danger', T('剪贴板不可用，请手动选择令牌文本。', 'Clipboard unavailable; select the token manually.'));
      }
      return;
    }
    if (action === 'dismiss-token') { state.tokenReveal = null; renderToken(); return; }
    if (action === 'station-disable') {
      if (!window.confirm(T('停用号机会立即撤销它的活动租约并停止号机进程，继续？', 'Disabling the station revokes its active lease and stops the runner. Continue?'))) return;
      void runAction((sid) => bridge.updateStation(sid, { status: 'disabled' }), id, T('号机已停用。', 'Station disabled.'));
      return;
    }
    if (action === 'station-enable') {
      void runAction((sid) => bridge.updateStation(sid, { enabled: true }), id, T('号机已启用，等待出口校验。', 'Station enabled; awaiting egress verification.'));
      return;
    }
    if (action === 'station-reset') {
      if (!window.confirm(T('重置校验会撤销活动租约并要求号机重新通过出口 IP 校验，继续？', 'Resetting verification revokes the active lease and requires a fresh egress IP check. Continue?'))) return;
      void runAction((sid) => bridge.updateStation(sid, { status: 'unconfigured' }), id, T('已重置，等待号机重新校验。', 'Reset; awaiting fresh verification.'));
      return;
    }
    if (action === 'station-rotate') {
      if (!window.confirm(T('轮换后旧号机令牌立即失效，本机号机进程会用新令牌重启，继续？', 'Rotating invalidates the old station token immediately and restarts the local runner with the new token. Continue?'))) return;
      void runAction((sid) => bridge.rotateStationToken(sid), id, T('号机令牌已轮换。', 'Station token rotated.'));
      return;
    }
    if (action === 'station-edit') {
      const station = stationById(id);
      if (!station || !nodes.editForm) return;
      const form = nodes.editForm;
      const set = (name, value) => { const input = form.querySelector(`[name="${name}"]`); if (input) input.value = value ?? ''; };
      set('id', station.id);
      set('label', station.label || '');
      set('accountLabel', station.accountLabel || '');
      set('expectedIp', station.expectedIp || '');
      set('proxyUrl', '');
      set('accountSecret', '');
      set('browserPath', station.runner?.settings?.browserPath || '');
      set('initialUrl', station.runner?.settings?.initialUrl || '');
      if (nodes.editTitle) nodes.editTitle.textContent = `${T('正在编辑', 'Editing')}：${station.label || station.id}（${serviceLabel(station.service)}）`;
      if (nodes.editSection) nodes.editSection.hidden = false;
      if (nodes.stationForm) nodes.stationForm.hidden = true;
      if (typeof nodes.editSection?.scrollIntoView === 'function') nodes.editSection.scrollIntoView({ block: 'nearest' });
      form.querySelector('input[name="label"]')?.focus();
      return;
    }
    if (action === 'cancel-edit-form') {
      if (nodes.editSection) nodes.editSection.hidden = true;
      return;
    }
    if (action === 'station-restart') {
      void runAction((sid) => bridge.restartRunner(sid), id, T('号机进程已重启。', 'Runner restarted.'));
      return;
    }
    if (action === 'member-toggle') {
      const enabled = target.getAttribute('data-enabled') === 'true';
      void runAction((memberId) => bridge.updateMember(memberId, { enabled }), id, enabled ? T('成员已启用。', 'Member enabled.') : T('成员已停用，相关排队/租约已撤销。', 'Member disabled; queue/lease revoked.'));
      return;
    }
    if (action === 'force-release') {
      if (!window.confirm(T('强制归还该租约并分配给下一位排队者，继续？', 'Force-release this lease and promote the next waiter?'))) return;
      void runAction((leaseId) => bridge.forceRelease(leaseId), id, T('租约已强制归还。', 'Lease force-released.'));
      return;
    }
    if (action === 'renew') {
      void runAction((leaseId) => bridge.renew(leaseId), id, T('已续租 10 分钟（不超过 60 分钟上限）。', 'Renewed by 10 minutes (capped at 60 minutes).'));
      return;
    }
    if (action === 'release') {
      void runAction((leaseId) => bridge.release(leaseId), id, T('已归还，下一位排队者将自动获得租约。', 'Released; the next waiter is promoted automatically.'));
      return;
    }
  });

  host.addEventListener('submit', (event) => {
    const form = event.target;
    if (!form || typeof form.getAttribute !== 'function') return;
    event.preventDefault();
    const kind = form.getAttribute('data-admin-form');
    const formData = new globalThis.FormData(form);
    if (kind === 'station') {
      const input = {
        label: String(formData.get('label') || '').trim(),
        service: String(formData.get('service') || '').trim().toLowerCase(),
        accountLabel: String(formData.get('accountLabel') || '').trim(),
        expectedIp: String(formData.get('expectedIp') || '').trim(),
        proxyUrl: String(formData.get('proxyUrl') || '').trim(),
        accountSecret: String(formData.get('accountSecret') || ''),
        browserPath: String(formData.get('browserPath') || '').trim(),
        initialUrl: String(formData.get('initialUrl') || '').trim(),
      };
      runAction((payload) => bridge.createStation(payload), input, T('号机已创建，已尝试启动固定 IP 号机进程。', 'Station created; the pinned-IP runner was started.')).then(() => {
        form.reset();
        if (nodes.stationForm) nodes.stationForm.hidden = true;
        const serviceInput = form.querySelector('input[name="service"]');
        if (serviceInput) serviceInput.value = 'google';
      });
      return;
    }
    if (kind === 'member') {
      const name = String(formData.get('name') || '').trim();
      runAction((payload) => bridge.createMember(payload), name, T('成员已创建，令牌只显示一次。', 'Member created; the token is shown once.')).then(() => {
        form.reset();
        if (nodes.memberForm) nodes.memberForm.hidden = true;
      });
      return;
    }
    if (kind === 'station-edit') {
      const id = String(formData.get('id') || '');
      const patch = {
        label: String(formData.get('label') || '').trim(),
        accountLabel: String(formData.get('accountLabel') || '').trim() || null,
        expectedIp: String(formData.get('expectedIp') || '').trim(),
        runnerSettings: {
          browserPath: String(formData.get('browserPath') || '').trim(),
          initialUrl: String(formData.get('initialUrl') || '').trim(),
        },
      };
      const proxyUrl = String(formData.get('proxyUrl') || '').trim();
      const accountSecret = String(formData.get('accountSecret') || '');
      if (proxyUrl) patch.proxyUrl = proxyUrl;
      if (accountSecret) patch.accountSecret = accountSecret;
      runAction((payload) => bridge.updateStation(payload.id, payload.patch), { id, patch }, T('号机已更新，号机进程将按新配置重启。', 'Station updated; the runner restarts with the new settings.')).then(() => {
        form.reset();
        if (nodes.editSection) nodes.editSection.hidden = true;
      });
      return;
    }
    if (kind === 'borrow') {
      const input = {
        service: String(formData.get('service') || '').trim().toLowerCase(),
        purpose: String(formData.get('purpose') || '').trim(),
      };
      void runAction((payload) => bridge.borrow(payload), input, T('借用请求已提交。', 'Borrow request submitted.'));
    }
  });

  void refreshAll();
  state.timer = setInterval(() => {
    if (typeof document.hidden === 'boolean' && document.hidden) return;
    void refreshAll();
  }, intervalMs);

  return {
    refresh: refreshAll,
    getState: () => state,
    dispose: () => clearInterval(state.timer),
    host,
  };
}
