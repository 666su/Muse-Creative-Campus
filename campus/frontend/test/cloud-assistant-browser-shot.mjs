#!/usr/bin/env node
// Real Chrome (headless, isolated profile) synthetic screenshot for the
// workstation cloud bubble. Uses the real frontend/backend/host with a seeded
// 100-member synthetic demo DB and an injected mock campusDesktop preload
// bridge; no real accounts, credentials, or production instance are touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from '../../backend/src/app.js';
import { createCampusHost } from '../../host/server.mjs';
import { seedDemoDatabase } from '../../../scripts/seed-campus-org-demo.mjs';
import { officeKeyForMemberId } from '../../../src/office-scheduler.js';
import { connect } from './cdp-client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const EVIDENCE_DIR = path.join(PROJECT_ROOT, 'docs/evidence/cloud-assistant-2026-12-28');
const CHROME = process.env.MUSE_CHROME_EXE || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ADMIN = 'b'.repeat(64);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}
async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function waitUntil(fn, timeout = 20000, interval = 120) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { const value = await fn(); if (value) return value; } catch { /* retry */ }
    await sleep(interval);
  }
  return null;
}
async function listPages(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (!res.ok) return [];
    const raw = await res.json();
    return raw.filter((t) => t.type === 'page');
  } catch { return []; }
}
async function main() {
  if (!fs.existsSync(CHROME)) throw new Error(`Chrome not found: ${CHROME}`);
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const tempRoot = path.join(os.tmpdir(), `muse-cloud-browser-shot-${process.pid}-${Date.now()}`);
  const dataDir = path.join(tempRoot, 'data');
  const chromeProfile = path.join(tempRoot, 'chrome-profile');
  fs.mkdirSync(path.join(dataDir, 'campus'), { recursive: true });
  fs.mkdirSync(chromeProfile, { recursive: true });
  const officeDb = path.join(dataDir, 'campus', 'office.sqlite3');
  seedDemoDatabase({ dbPath: officeDb, total: 100 });
  let picked;
  const db = new DatabaseSync(officeDb, { readOnly: true });
  try {
    const rows = db.prepare(`
      SELECT m.id, m.name, m.home_department AS deptId, d.name AS deptName, d.company_id AS companyId
      FROM office_members m JOIN office_departments d ON d.id=m.home_department
      WHERE m.role='employee' AND d.company_id IS NOT NULL
      ORDER BY d.company_id, d.id, m.id LIMIT 1
    `).all();
    const row = rows[0];
    if (!row) throw new Error('no synthetic employee found');
    picked = { ...row, officeKey: officeKeyForMemberId(row.id) };
  } finally {
    db.close();
  }
  const backend = createServer({
    adminToken: ADMIN,
    dataDir,
    officeDbPath: officeDb,
    officeSource: 'demo',
    accountStationUrl: null,
    stationCacheMs: 0,
    env: {},
    logRequests: false,
  });
  const backendPort = await listen(backend);
  const host = createCampusHost({
    frontendDir: path.join(PROJECT_ROOT, 'campus/frontend'),
    publicDir: path.join(PROJECT_ROOT, 'public'),
    backendUrl: `http://127.0.0.1:${backendPort}`,
    stationUrl: null,
  });
  const hostPort = await listen(host);
  const hostOrigin = `http://127.0.0.1:${hostPort}`;
  const cdpPort = await freePort();
  const chrome = spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${chromeProfile}`,
    '--window-size=1440,900',
    '--disable-gpu',
    '--enable-unsafe-swiftshader',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let chromeLog = '';
  chrome.stderr.on('data', (chunk) => { chromeLog += chunk.toString('utf8'); });
  try {
    const target = await waitUntil(async () => (await listPages(cdpPort))[0], 15000, 150);
    if (!target) throw new Error(`Chrome target did not appear: ${chromeLog.slice(-400)}`);
    const cdp = await connect(target.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    const evaluate = async (expression) => {
      const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'evaluate failed');
      return r.result?.value;
    };
    const mockBridge = `(() => {
      const ADMIN = ${JSON.stringify(ADMIN)};
      const state = () => ({ ok: true, state: {
        status: 'ready',
        message: {
          text: '浏览器合成：最近实际同步的助手消息。\\n第二行说明来源与时间，仅用于合成验收；这不是真实 Muse 回复。',
          source: 'cloud-assistant',
          syncedAt: ${Date.now() - 60000},
          messageAt: ${Date.now() - 120000},
        },
      } });
      window.campusDesktop = {
        isDesktop: true,
        operatorToken: async () => ADMIN,
        listPrompts: async () => [],
        onPromptsChanged: () => () => {},
        openCloudChat: async () => ({ ok: true }),
        openAccountManager: async () => true,
        openSettings: async () => true,
        getCloudAssistant: async () => state(),
        syncCloudAssistant: async () => state(),
        onCloudAssistantChanged: () => () => {},
      };
    })();`;
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: mockBridge });
    const url = `${hostOrigin}/campus-overview.html?zone=company:${encodeURIComponent(picked.companyId)}&member=${encodeURIComponent(picked.officeKey)}`;
    await cdp.send('Page.navigate', { url });
    await waitUntil(() => evaluate('window.__CAMPUS_OVERVIEW__?.snapshot().state === "ready"'), 30000, 150);
    const bubbleText = await waitUntil(async () => {
      const text = await evaluate(`document.querySelector('.cloud-bubble:not([hidden]) .cloud-bubble-text')?.textContent || ''`);
      return text.includes('浏览器合成') ? text : null;
    }, 15000, 120);
    if (!bubbleText) throw new Error('browser synthetic cloud bubble did not appear');
    const icons = await evaluate(`document.querySelectorAll('.work-cloud').length`);
    const visibleAnchors = await evaluate(`[...document.querySelectorAll('.cloud-bubble')].filter(el => !el.hidden).length`);
    if (icons !== 0 || visibleAnchors !== 1) throw new Error(`unexpected cloud icons=${icons} bubbles=${visibleAnchors}`);
    const shot1 = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'browser-cloud-bubble.png'), Buffer.from(shot1.data, 'base64'));
    await evaluate(`document.querySelector('.cloud-bubble:not([hidden])').click()`);
    await waitUntil(() => evaluate('!document.getElementById("cloud-detail").hidden'), 5000, 100);
    const modal = await evaluate(`({
      body: document.getElementById('cloud-detail-body').textContent,
      source: document.getElementById('cloud-detail-source').textContent,
      synced: document.getElementById('cloud-detail-synced').textContent,
    })`);
    if (!modal.body.includes('浏览器合成') || modal.source !== 'Muse 云端助手消息（只读同步）' || modal.synced === '—') {
      throw new Error(`browser modal missing full text/source/time: ${JSON.stringify(modal)}`);
    }
    const shot2 = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'browser-cloud-fulltext.png'), Buffer.from(shot2.data, 'base64'));
    console.log(JSON.stringify({
      ok: true,
      member: picked.name,
      companyId: picked.companyId,
      deptId: picked.deptId,
      bubblePreview: bubbleText,
      modalSource: modal.source,
      modalSynced: modal.synced,
      screenshots: ['browser-cloud-bubble.png', 'browser-cloud-fulltext.png'],
    }, null, 2));
    cdp.close();
  } finally {
    try { chrome.kill(); } catch { /* ignore */ }
    try { host.close(); } catch { /* ignore */ }
    try { backend.closeAllConnections?.(); backend.close(); } catch { /* ignore */ }
    await sleep(250);
    try { fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 }); } catch { /* ignore */ }
  }
}
main().catch((error) => { console.error(error?.stack || error); process.exit(1); });
