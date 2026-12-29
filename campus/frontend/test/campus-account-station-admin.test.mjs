/**
 * Renderer-only tests for the desktop admin console helpers.
 *
 * Run directly:
 *   node --test campus/frontend/test/campus-account-station-admin.test.mjs
 *
 * The controller itself is exercised in the real Electron walkthrough; these
 * tests pin down escaping, honest status labels and the one-time token notice.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHtml,
  renderAuditHtml,
  renderBorrowPanelHtml,
  renderMembersHtml,
  renderQueueHtml,
  renderStationsHtml,
  renderTokenRevealHtml,
  runnerEventLabel,
  runnerStatusView,
  serviceLabel,
  stationStatusView,
} from '../campus-account-station-admin.js';

test('station cards show honest status, runner state and escaped labels', () => {
  assert.equal(escapeHtml('<img src=x onerror="a&b">'), '&lt;img src=x onerror=&quot;a&amp;b&quot;&gt;');
  assert.equal(serviceLabel('google'), 'Google');
  assert.equal(serviceLabel('custom'), 'custom');

  const html = renderStationsHtml({
    stations: [{
      id: 'stn_12345678-1234-1234-1234-1234567890ab',
      label: '<b>Google 号机</b>',
      service: 'google',
      accountLabel: '<script>x</script>',
      expectedIp: '203.0.113.10',
      observedIp: '198.51.100.7',
      status: 'active',
      heartbeatFresh: false,
      lastHeartbeatAt: null,
      configStatus: { accountSecretSet: true, proxyUrlSet: true, readable: true },
      runner: {
        running: true,
        pid: 4242,
        exitCode: null,
        error: null,
        lastEvent: { event: 'ip.verify_failed', code: 'EAI_AGAIN', message: 'dns <failed>' },
        lastLine: '',
        session: null,
      },
    }],
  });
  assert.match(html, /&lt;b&gt;Google 号机&lt;\/b&gt;/);
  assert.ok(!html.includes('<b>Google'));
  assert.ok(!html.includes('<script>x</script>'));
  assert.match(html, /已激活 · 心跳过期/);
  assert.match(html, /203\.0\.113\.10/);
  assert.match(html, /198\.51\.100\.7/);
  assert.match(html, /运行中 · PID 4242/);
  assert.match(html, /出口 IP 校验失败，未发送心跳/);
  assert.match(html, /dns &lt;failed&gt;/);
  assert.match(html, /data-admin-action="station-disable"/);
  assert.match(html, /data-admin-action="station-reset"/);
  assert.match(html, /data-admin-action="station-edit"/);
  assert.match(html, /data-admin-action="station-rotate"/);
  assert.match(html, /data-admin-action="station-restart"/);

  const blocked = stationStatusView({ status: 'blocked' });
  assert.equal(blocked.tone, 'danger');
  assert.match(blocked.label, /已阻断/);
  const disabled = renderStationsHtml({
    stations: [{ id: 'stn_x', label: 'X', service: 'github', status: 'disabled', runner: { running: false, exitCode: 0 } }],
  });
  assert.match(disabled, /已停用/);
  assert.match(disabled, /data-admin-action="station-enable"/);
  assert.doesNotMatch(disabled, /data-admin-action="station-disable"/);

  assert.match(renderStationsHtml({ stations: [] }), /还没有配置号机/);
  assert.match(renderStationsHtml({}), /还没有配置号机/);
  assert.equal(runnerStatusView(null).tone, 'muted');
  assert.equal(runnerStatusView({ running: false, exitCode: 3, error: null }).tone, 'warn');
  assert.equal(runnerEventLabel({ event: 'heartbeat.ok' }), '出口 IP 校验通过，心跳已上报');
  assert.match(runnerEventLabel({ event: 'heartbeat.ok', message: 'ok' }), /heartbeat\.ok|出口 IP/);
});

test('borrow panel shows active lease, waiting position and one-time controls', () => {
  const future = new Date(Date.now() + 9 * 60 * 1000).toISOString();
  const active = renderBorrowPanelHtml({
    ok: true,
    lease: {
      id: 'lse_12345678-1234-1234-1234-1234567890ab',
      purpose: '写作 <script>alert(1)</script>',
      expiresAt: future,
      station: { id: 'stn_1', label: 'Google 号机 1', service: 'google' },
      runner: {
        running: true,
        session: { cdpEndpoint: 'http://127.0.0.1:9222', leaseId: 'lse_12345678-1234-1234-1234-1234567890ab' },
      },
    },
    waitingTickets: [],
  });
  assert.match(active, /正在使用：Google/);
  assert.match(active, /Google 号机 1/);
  assert.match(active, /写作 &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(active, /CDP http:\/\/127\.0\.0\.1:9222/);
  assert.match(active, /data-admin-action="renew"/);
  assert.match(active, /data-admin-action="release"/);
  assert.doesNotMatch(active, /data-admin-form="borrow"/);

  const waiting = renderBorrowPanelHtml({
    ok: true,
    lease: null,
    waitingTickets: [{ service: 'google', position: 2, purpose: '排队任务' }],
  });
  assert.match(waiting, /排队位置 #2/);
  assert.match(waiting, /排队任务/);
  assert.match(waiting, /号机空闲并完成校验后会自动分配/);

  const idle = renderBorrowPanelHtml({ ok: true, lease: null, waitingTickets: [] });
  assert.match(idle, /data-admin-form="borrow"/);
  assert.match(idle, /借用共享账号/);
  const failed = renderBorrowPanelHtml({ ok: false, error: '控制面不可达' });
  assert.match(failed, /cas-admin-error/);
  assert.match(failed, /控制面不可达/);
});

test('members, queue, audit and token reveal escape data and show operator state', () => {
  const members = renderMembersHtml({
    operator: { memberId: 'mem_operator', name: '本机操作员' },
    members: [
      {
        id: 'mem_operator',
        name: '<i>本机操作员</i>',
        enabled: true,
        activeLease: { service: 'google', stationLabel: 'G1', expiresAt: new Date().toISOString() },
      },
      { id: 'mem_2', name: 'Muse 016', enabled: false, activeLease: null },
    ],
  });
  assert.match(members, /&lt;i&gt;本机操作员&lt;\/i&gt;/);
  assert.ok(!members.includes('<i>本机操作员</i>'));
  assert.match(members, /本机操作员<\/span>/);
  assert.match(members, /已启用/);
  assert.match(members, /已停用/);
  assert.match(members, /data-enabled="false"/);
  assert.match(members, /data-enabled="true"/);
  assert.match(renderMembersHtml({ members: [] }), /还没有成员令牌/);

  const queue = renderQueueHtml({
    queue: [{ position: 1, service: 'google', memberName: 'Muse <016>', purpose: 'p', enqueuedAt: new Date().toISOString() }],
    activeLeases: [{
      id: 'lse_1', memberName: 'Muse 016', service: 'google', stationLabel: 'G1',
      purpose: 'p', state: 'active', expiresAt: new Date(Date.now() + 60000).toISOString(),
    }],
    leases: [{ id: 'lse_0', memberName: 'Muse 017', service: 'github', stationLabel: 'GH1', purpose: 'p', state: 'released', expiresAt: new Date().toISOString() }],
  });
  assert.match(queue, /Muse &lt;016&gt;/);
  assert.ok(!queue.includes('Muse <016>'));
  assert.match(queue, /data-admin-action="force-release"/);
  assert.match(queue, /最近结束的租约/);
  assert.match(queue, /released/);

  const audit = renderAuditHtml({
    audit: [{
      at: new Date().toISOString(),
      action: 'station.created',
      actor: { type: 'admin', id: 'admin' },
      target: { type: 'station', id: 'stn_1' },
      result: 'unconfigured',
    }],
  });
  assert.match(audit, /station\.created/);
  assert.match(audit, /stn_1/);
  assert.match(renderAuditHtml({ audit: [] }), /暂无审计记录/);

  const token = renderTokenRevealHtml({ title: '号机令牌', token: 'stn_secret_token_value' });
  assert.match(token, /只显示这一次/);
  assert.match(token, /stn_secret_token_value/);
  assert.match(token, /data-admin-action="copy-token"/);
  assert.match(token, /data-admin-action="dismiss-token"/);
  assert.equal(renderTokenRevealHtml(null), '');
});
