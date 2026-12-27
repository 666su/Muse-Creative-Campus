/**
 * Minimal Chrome DevTools Protocol client (no dependencies) used by the
 * local verification script. Node 22+ provides fetch + WebSocket globally.
 */
import { writeFileSync } from 'node:fs';

export const CDP_PORT = Number(process.env.CDP_PORT || 9334);
export const BASE_URL = `http://127.0.0.1:${CDP_PORT}`;

export async function listTargets() {
  const res = await fetch(`${BASE_URL}/json/list`);
  return res.json();
}

export async function newPage(url = 'about:blank') {
  const res = await fetch(`${BASE_URL}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  return res.json();
}

export async function closeTarget(id) {
  try {
    await fetch(`${BASE_URL}/json/close/${id}`);
  } catch {}
}

export function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    const listeners = new Map();
    const client = {
      ws,
      send(method, params = {}) {
        const id = ++seq;
        ws.send(JSON.stringify({ id, method, params }));
        return new Promise((res, rej) => pending.set(id, { res, rej, method }));
      },
      on(event, fn) {
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(fn);
      },
      close() {
        try {
          ws.close();
        } catch {}
      },
    };
    ws.addEventListener('open', () => resolve(client));
    ws.addEventListener('error', (e) => reject(e));
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const { res, rej, method } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(`${method}: ${msg.error.message}`));
        else res(msg.result);
      } else if (msg.method) {
        for (const fn of listeners.get(msg.method) || []) fn(msg.params);
      }
    });
  });
}

export async function openStudio({ width = 1440, height = 900, mobile = false, dsf = null, url = 'http://127.0.0.1:47960/', beforeNavigate = null } = {}) {
  const target = await newPage('about:blank');
  const cdp = await connect(target.webSocketDebuggerUrl);
  const logs = [];
  const errors = [];
  cdp.on('Runtime.consoleAPICalled', (p) => {
    const text = (p.args || []).map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type)).join(' ');
    logs.push({ type: p.type, text });
    if (p.type === 'error') errors.push(text);
  });
  cdp.on('Runtime.exceptionThrown', (p) => {
    const d = p.exceptionDetails;
    errors.push(`EXCEPTION: ${d.text} ${d.exception?.description || ''}`.trim());
  });
  cdp.on('Log.entryAdded', (p) => {
    if (p.entry.level === 'error') errors.push(`LOG: ${p.entry.text}`);
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: dsf || (mobile ? 2 : 1),
    mobile,
    screenWidth: width,
    screenHeight: height,
  });
  if (mobile) {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await cdp.send('Emulation.setEmitTouchEventsForMouse', { enabled: false });
  } else {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  }
  if (beforeNavigate) await beforeNavigate(cdp);
  await cdp.send('Page.navigate', { url });

  async function evaluate(expression, awaitPromise = true) {
    const r = await cdp.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      throw new Error(`evaluate failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    }
    return r.result?.value;
  }

  async function waitFor(expression, timeout = 30000, interval = 200) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        const v = await evaluate(`Boolean(${expression})`);
        if (v) return true;
      } catch {}
      await sleep(interval);
    }
    return false;
  }

  async function screenshot(filePath) {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    writeFileSync(filePath, Buffer.from(r.data, 'base64'));
  }

  async function mouseClick(x, y, opts = {}) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', ...opts });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1, ...opts });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 0, ...opts });
  }

  async function mouseDrag(x1, y1, x2, y2, { steps = 12, modifiers = 0, button = 'left', delay = 16 } = {}) {
    const buttons = button === 'right' ? 2 : 1;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, button: 'none', modifiers });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button, clickCount: 1, buttons, modifiers });
    for (let i = 1; i <= steps; i++) {
      const x = x1 + ((x2 - x1) * i) / steps;
      const y = y1 + ((y2 - y1) * i) / steps;
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button, buttons, modifiers });
      await sleep(delay);
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button, clickCount: 1, buttons: 0, modifiers });
  }

  async function mouseWheel(x, y, deltaY) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
  }

  async function touchTap(x, y) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    await sleep(60);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }

  async function clickSelector(selector) {
    const pt = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!pt) throw new Error(`selector not found: ${selector}`);
    await mouseClick(pt.x, pt.y);
    return pt;
  }

  return { cdp, target, logs, errors, evaluate, waitFor, screenshot, mouseClick, mouseDrag, mouseWheel, touchTap, clickSelector, close: () => cdp.close() };
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
