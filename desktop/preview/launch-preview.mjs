#!/usr/bin/env node
// Isolated local Electron preview for the account node/browser-environment UI.
//
// Launches a NORMAL Electron app window (NO remote-debugging port) against:
//   - a local mock "muse.ai" target page (never the real service),
//   - a local mock fixed-node HTTP proxy,
//   - isolated MUSE_CAMPUS_DESKTOP_USERDATA inside this preview directory,
//   - synthetic accounts seeded only on first run (or with --reset).
//
// It does not touch real Muse accounts/logins, %APPDATA%, old 叠号 data, or the
// installed app. This file and the app/electron-dist copies live on a local
// disk because Electron crashes when run directly from the aDrive virtual disk.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PREVIEW_DIR = path.resolve(process.env.MUSE_PREVIEW_DIR || path.dirname(fileURLToPath(import.meta.url)));
const APP_DIR = path.resolve(process.env.MUSE_PREVIEW_APP_DIR || path.join(PREVIEW_DIR, 'app'));
const ELECTRON_EXE = path.resolve(process.env.MUSE_PREVIEW_ELECTRON || path.join(PREVIEW_DIR, 'electron-dist', 'electron.exe'));
const USER_DATA = path.resolve(process.env.MUSE_PREVIEW_USERDATA || path.join(PREVIEW_DIR, 'userdata'));
const TARGET_PORT = Number(process.env.MUSE_PREVIEW_TARGET_PORT || 47872);
const PROXY_PORT = Number(process.env.MUSE_PREVIEW_PROXY_PORT || 47871);
const ECHO_PORT = Number(process.env.MUSE_PREVIEW_ECHO_PORT || 47873);
const CLOUD_URL = `http://127.0.0.1:${TARGET_PORT}/cloud`;
const ECHO_URL = `http://127.0.0.1:${ECHO_PORT}/ip`;
const PREVIEW_EXIT_IP = '203.0.113.77';
const RESET = process.argv.includes('--reset');
const PROXY_MARKER = 'local-preview-proxy';

function fail(message) {
  console.error(`[preview] ${message}`);
  process.exit(1);
}

if (!fs.existsSync(path.join(APP_DIR, 'desktop', 'main.mjs'))) fail(`找不到预览应用副本：${APP_DIR}`);
if (!fs.existsSync(ELECTRON_EXE)) fail(`找不到本地 Electron 运行时：${ELECTRON_EXE}`);

async function seedAccountsIfNeeded() {
  const accountsFile = path.join(USER_DATA, 'accounts.json');
  if (fs.existsSync(accountsFile) && !RESET) return;
  fs.mkdirSync(USER_DATA, { recursive: true });
  const mod = await import(pathToFileURL(path.join(APP_DIR, 'desktop', 'account-environment.mjs')).href);
  const idA = 'a1111111-1111-4111-8111-111111111111';
  const idB = 'b2222222-2222-4222-8222-222222222222';
  const idC = 'c3333333-3333-4333-8333-333333333333';
  const settingsA = mod.resolveEffectiveSettings({
    network: { mode: 'fixed', node: { protocol: 'http', host: '127.0.0.1', port: PROXY_PORT } },
    timezone: 'Asia/Tokyo',
    browser: { locale: 'auto', screen: 'auto' },
  }, null, { accountId: idA }).settings;
  const settingsB = mod.resolveEffectiveSettings({
    network: { mode: 'direct' },
    timezone: 'America/New_York',
    browser: { locale: 'auto', screen: '1920x1080' },
  }, null, { accountId: idB }).settings;
  const accounts = [
    {
      id: idA,
      providerId: 'muse',
      alias: '合成账号 A · 固定节点东京（预览）',
      createdAt: Date.now() - 300000,
      ...settingsA,
      settingsRevision: 0,
    },
    {
      id: idB,
      providerId: 'muse',
      alias: '合成账号 B · 直连纽约（预览）',
      createdAt: Date.now() - 200000,
      ...settingsB,
      settingsRevision: 0,
    },
    {
      // Deliberately an old-format record (no network/timezone/browser fields).
      id: idC,
      providerId: 'muse',
      alias: '旧记录（合成预览）',
      createdAt: 1700000000000,
    },
  ];
  fs.writeFileSync(accountsFile, JSON.stringify({ version: 1, accounts }, null, 2), { mode: 0o600 });
  try { fs.rmSync(path.join(USER_DATA, 'account-proxy-secrets.json'), { force: true }); } catch { /* ignore */ }
  console.log(`[preview] 已写入隔离合成账号数据：${accountsFile}`);
}

function renderCloudPage(requestInfo) {
  const info = {
    viaProxy: requestInfo.viaProxy,
    path: requestInfo.path,
    acceptLanguage: requestInfo.acceptLanguage,
    requestUserAgent: requestInfo.userAgent,
  };
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>本地模拟云端 · Muse 环境预览</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; background: linear-gradient(160deg, #eef4fb, #f8f6f1 55%, #eef8f5); color: #172536; font: 14px/1.6 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; padding: 28px 22px; }
  .wrap { max-width: 920px; margin: 0 auto; }
  .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; background: #173a5e; color: #fff; font-size: 12px; letter-spacing: .02em; }
  h1 { margin: 14px 0 6px; font-size: 25px; letter-spacing: -.01em; }
  .lead { margin: 0 0 18px; color: #53677c; }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .card { background: rgba(255,255,255,.86); border: 1px solid rgba(23,58,94,.12); border-radius: 14px; padding: 14px 16px; box-shadow: 0 8px 26px rgba(23,58,94,.06); min-width: 0; }
  .card.wide { grid-column: 1 / -1; }
  .k { color: #65798d; font-size: 12px; margin-bottom: 4px; }
  .v { font-size: 16px; font-weight: 600; word-break: break-word; }
  .v.small { font-size: 12.5px; font-weight: 500; font-family: ui-monospace, Consolas, monospace; word-break: break-all; }
  .ok { color: #0f7a5a; }
  .warn { color: #9a5b12; }
  .foot { margin-top: 16px; color: #6d8093; font-size: 12px; }
  @media (max-width: 680px) { .grid { grid-template-columns: 1fr; } }
</style></head><body><div class="wrap">
  <span class="badge">本地模拟云端 · 合成预览（非真实 muse.ai）</span>
  <h1>账号节点与浏览器环境预览</h1>
  <p class="lead">这是本机模拟页面，用于验证每个账号的代理路由、IANA 时区、语言与稳定显示环境；不连接真实 Muse，不涉及真实登录。</p>
  <div class="grid">
    <div class="card"><div class="k">网络路径（由本地请求头判定）</div><div class="v" id="route"></div></div>
    <div class="card"><div class="k">请求 Accept-Language</div><div class="v" id="accept"></div></div>
    <div class="card"><div class="k">实际 JS 时区（Intl / Date）</div><div class="v" id="tz"></div></div>
    <div class="card"><div class="k">实际 JS 语言</div><div class="v" id="lang"></div></div>
    <div class="card"><div class="k">稳定显示尺寸（screen）</div><div class="v" id="screen"></div></div>
    <div class="card"><div class="k">硬件环境字段</div><div class="v" id="hw"></div></div>
    <div class="card wide"><div class="k">实际 navigator.userAgent（已去除 Electron/应用标识）</div><div class="v small" id="ua"></div></div>
    <div class="card wide"><div class="k">请求 User-Agent</div><div class="v small" id="reqUa"></div></div>
  </div>
  <p class="foot">提示：点「账号管理」卡片中的「打开云端对话页」会在各自独立的 Chromium 会话（persist:muse-&lt;uuid&gt;）中打开本页。不同账号应显示不同的时区/语言/显示尺寸与网络路径（固定节点经模拟代理，直连不经代理）。</p>
</div>
<script id="request-info" type="application/json">${JSON.stringify(info).replace(/</g, '\\u003c')}</script>
<script>
(function () {
  var info = JSON.parse(document.getElementById('request-info').textContent);
  var summer = new Date('2026-07-01T12:00:00Z');
  var tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  function setText(id, text) { document.getElementById(id).textContent = text; }
  var route = document.getElementById('route');
  route.textContent = info.viaProxy ? '经本地模拟固定节点代理（x-preview-proxy）' : '直连（未经模拟代理）';
  route.className = 'v ' + (info.viaProxy ? 'ok' : 'warn');
  setText('accept', info.acceptLanguage || '(空)');
  setText('tz', tz + '（2026-07-01T12:00Z → ' + summer.getHours() + ' 点，offset ' + summer.getTimezoneOffset() + ' 分钟）');
  setText('lang', navigator.language + (navigator.languages && navigator.languages.length ? ' / ' + navigator.languages.join(', ') : ''));
  setText('screen', screen.width + '×' + screen.height + '（可用高 ' + screen.availHeight + '，色彩深度 ' + screen.colorDepth + '）');
  setText('hw', (navigator.hardwareConcurrency || '—') + ' 核 / ' + (navigator.deviceMemory || '—') + ' GB');
  setText('ua', navigator.userAgent);
  setText('reqUa', info.requestUserAgent || '(空)');
})();
</script></body></html>`;
}

async function listen(server, port, label) {
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  }).catch((error) => {
    fail(`无法监听本地模拟${label}端口 ${port}（${error.code || error.message}）。请关闭占用该端口的程序，或用环境变量指定空闲端口（会重置预览账号绑定）。`);
  });
}

async function main() {
  await seedAccountsIfNeeded();
  const targetServer = http.createServer((req, res) => {
    const requestInfo = {
      viaProxy: req.headers['x-preview-proxy'] === PROXY_MARKER,
      path: req.url,
      acceptLanguage: String(req.headers['accept-language'] || ''),
      userAgent: String(req.headers['user-agent'] || ''),
    };
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(renderCloudPage(requestInfo));
  });
  const proxyState = { hits: 0 };
  const echoServer = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ip: PREVIEW_EXIT_IP }));
  });
  const proxyServer = http.createServer((req, res) => {
    proxyState.hits += 1;
    let targetUrl;
    try {
      targetUrl = new URL(req.url);
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    const upstreamPort = Number(targetUrl.port);
    if (targetUrl.hostname !== '127.0.0.1' || (upstreamPort !== TARGET_PORT && upstreamPort !== ECHO_PORT)) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('preview proxy only routes to the local mock target/echo');
      return;
    }
    const headers = { ...req.headers };
    delete headers['proxy-authorization'];
    delete headers['proxy-connection'];
    headers.host = `127.0.0.1:${upstreamPort}`;
    headers['x-preview-proxy'] = PROXY_MARKER;
    const upstream = http.request({
      host: '127.0.0.1',
      port: upstreamPort,
      method: req.method,
      path: `${targetUrl.pathname}${targetUrl.search}`,
      headers,
    }, (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    });
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('preview proxy upstream error');
    });
    req.pipe(upstream);
  });
  await listen(targetServer, TARGET_PORT, '云端');
  await listen(echoServer, ECHO_PORT, 'IP 回显');
  await listen(proxyServer, PROXY_PORT, '代理');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.MUSE_CAMPUS_DESKTOP_USERDATA = USER_DATA;
  env.MUSE_CAMPUS_CLOUD_URL = CLOUD_URL;
  env.MUSE_CAMPUS_PROXY_TEST_ECHO_URL = ECHO_URL;
  console.log(`[preview] 本地模拟云端：${CLOUD_URL}`);
  console.log(`[preview] 本地模拟固定节点：http://127.0.0.1:${PROXY_PORT}（合成账号 A 使用；直连账号 B 不经代理）`);
  console.log(`[preview] 本地模拟 IP 回显：${ECHO_URL}（返回合成出口 IP ${PREVIEW_EXIT_IP}；仅点击「测试连接」时访问）`);
  console.log(`[preview] 隔离 userData：${USER_DATA}`);
  console.log('[preview] 以正常窗口启动 Electron（无远程调试端口）；在窗口顶栏点「账号管理」或按 Ctrl+2 查看合成账号。');
  const child = spawn(ELECTRON_EXE, [APP_DIR], { env, stdio: 'inherit', windowsHide: false });
  let stopping = false;
  const cleanup = () => {
    if (stopping) return;
    stopping = true;
    try { targetServer.close(); } catch { /* ignore */ }
    try { echoServer.close(); } catch { /* ignore */ }
    try { proxyServer.close(); } catch { /* ignore */ }
    try { if (child.exitCode === null) child.kill(); } catch { /* ignore */ }
  };
  process.on('SIGINT', () => { cleanup(); process.exit(0); });
  process.on('SIGTERM', () => { cleanup(); process.exit(0); });
  child.on('exit', (code) => {
    cleanup();
    process.exit(code == null ? 0 : code);
  });
}

main().catch((error) => {
  console.error(`[preview] 启动失败：${error?.stack || error}`);
  process.exit(1);
});
