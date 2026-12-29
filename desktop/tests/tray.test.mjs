import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TRAY_MENU_LABELS,
  TRAY_MINIMIZE_HINT,
  TRAY_TOOLTIP,
  attachMinimizeToTray,
  createTrayController,
  defaultTrayIconPath,
  getActiveTrayController,
} from '../tray.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function makeTempIcon() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-tray-test-'));
  const file = path.join(dir, 'icon.ico');
  fs.writeFileSync(file, Buffer.from('00000100', 'hex'));
  return { dir, file };
}

function makeFakes() {
  const created = [];
  const template = [];
  class FakeTray extends EventEmitter {
    constructor(iconPath) {
      super();
      this.iconPath = iconPath;
      this.tooltip = '';
      this.contextMenu = null;
      this.balloons = [];
      this.destroyed = false;
      this.destroyCalls = 0;
      created.push(this);
    }
    setToolTip(value) {
      this.tooltip = value;
    }
    setContextMenu(menu) {
      this.contextMenu = menu;
    }
    displayBalloon(balloon) {
      this.balloons.push(balloon);
    }
    destroy() {
      this.destroyed = true;
      this.destroyCalls += 1;
    }
  }
  const Menu = {
    buildFromTemplate(items) {
      template.push(...items);
      return { items };
    },
  };
  return { FakeTray, Menu, created, template };
}

test('default tray icon resolves to the existing build/icon.ico in dev', () => {
  const icon = defaultTrayIconPath();
  assert.equal(path.basename(icon), 'icon.ico');
  assert.equal(path.basename(path.dirname(icon)), 'build');
  assert.equal(icon, path.join(root, 'build', 'icon.ico'));
  assert.equal(fs.existsSync(icon), true);
  assert.ok(fs.statSync(icon).size > 0);
});

test('tray uses Electron Tray API with restore/accounts/quit menu and lifecycle', () => {
  const { dir, file } = makeTempIcon();
  const { FakeTray, Menu, created, template } = makeFakes();
  const calls = { restore: 0, accounts: 0, quit: 0 };
  let controller = null;
  try {
    controller = createTrayController({
      Tray: FakeTray,
      Menu,
      iconPath: file,
      onRestore: () => { calls.restore += 1; },
      onOpenAccounts: () => { calls.accounts += 1; },
      onQuit: () => { calls.quit += 1; },
      logger: { warn() {}, error() {} },
    });

    assert.equal(controller.available, true);
    assert.equal(getActiveTrayController(), controller);
    assert.equal(created.length, 1);
    const tray = created[0];
    assert.equal(tray.iconPath, file);
    assert.equal(tray.tooltip, TRAY_TOOLTIP);
    assert.deepEqual(
      tray.contextMenu.items.map((item) => item.type === 'separator' ? '---' : item.label),
      template.map((item) => item.type === 'separator' ? '---' : item.label),
    );
    assert.deepEqual(
      template.map((item) => item.type === 'separator' ? '---' : item.label),
      [TRAY_MENU_LABELS.restore, TRAY_MENU_LABELS.accounts, '---', TRAY_MENU_LABELS.quit],
    );
    assert.equal(template[0].label, '打开园区');
    assert.equal(template[1].label, '账号管理');
    assert.equal(template[3].label, '退出');

    tray.emit('click');
    assert.equal(calls.restore, 1);
    tray.emit('double-click');
    assert.equal(calls.restore, 2);
    template.find((item) => item.label === '打开园区').click();
    assert.equal(calls.restore, 3);
    template.find((item) => item.label === '账号管理').click();
    assert.equal(calls.accounts, 1);
    template.find((item) => item.label === '退出').click();
    assert.equal(calls.quit, 1);

    assert.equal(controller.showMinimizedHint(), true);
    assert.equal(tray.balloons.length, 1);
    assert.equal(tray.balloons[0].title, TRAY_TOOLTIP);
    assert.equal(tray.balloons[0].content, TRAY_MINIMIZE_HINT);
    assert.equal(tray.balloons[0].noSound, true);
    assert.equal(controller.showMinimizedHint(), false);
    assert.equal(tray.balloons.length, 1);

    controller.destroy();
    controller.destroy();
    assert.equal(controller.available, false);
    assert.equal(controller.tray, null);
    assert.equal(controller.menu, null);
    assert.equal(tray.destroyed, true);
    assert.equal(tray.destroyCalls, 1);
    assert.equal(getActiveTrayController(), null);
  } finally {
    controller?.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tray creation failure is contained and falls back to normal minimize', () => {
  const warnings = [];
  const { dir, file } = makeTempIcon();
  const { FakeTray, Menu, created } = makeFakes();
  try {
    const missing = createTrayController({
      Tray: FakeTray,
      Menu,
      iconPath: path.join(dir, 'missing.ico'),
      onRestore() {},
      logger: { warn: (message) => warnings.push(message), error() {} },
    });
    assert.equal(missing.available, false);
    assert.equal(missing.tray, null);
    assert.equal(created.length, 0);
    assert.match(warnings[0], /tray unavailable/);
    missing.destroy();

    let constructed = 0;
    const throwingTray = class {
      constructor() {
        constructed += 1;
        throw new Error('synthetic Tray failure');
      }
    };
    const failed = createTrayController({
      Tray: throwingTray,
      Menu,
      iconPath: file,
      onRestore() {},
      logger: { warn: (message) => warnings.push(message), error() {} },
    });
    assert.equal(failed.available, false);
    assert.equal(constructed, 1);
    assert.match(warnings.at(-1), /synthetic Tray failure/);
    assert.doesNotThrow(() => failed.destroy());

    const menuFails = createTrayController({
      Tray: FakeTray,
      Menu: { buildFromTemplate() { throw new Error('synthetic Menu failure'); } },
      iconPath: file,
      onRestore() {},
      logger: { warn: (message) => warnings.push(message), error() {} },
    });
    assert.equal(menuFails.available, false);
    assert.equal(created.at(-1).destroyed, true);
    assert.equal(created.at(-1).destroyCalls, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('minimize hides only on Windows while tray is available; otherwise normal minimize remains', () => {
  const makeWindow = () => {
    const win = new EventEmitter();
    win.hidden = 0;
    win.hide = () => { win.hidden += 1; };
    return win;
  };
  const event = () => {
    const ev = { prevented: false, preventDefault() { this.prevented = true; } };
    return ev;
  };

  const win = makeWindow();
  let hintCalls = 0;
  const controller = { available: true, showMinimizedHint: () => { hintCalls += 1; } };
  const detach = attachMinimizeToTray(win, controller, { platform: 'win32' });
  const ev1 = event();
  win.emit('minimize', ev1);
  assert.equal(ev1.prevented, true);
  assert.equal(win.hidden, 1);
  assert.equal(hintCalls, 1);

  controller.available = false;
  const ev2 = event();
  win.emit('minimize', ev2);
  assert.equal(ev2.prevented, false);
  assert.equal(win.hidden, 1);

  controller.available = true;
  detach();
  const ev3 = event();
  win.emit('minimize', ev3);
  assert.equal(ev3.prevented, false);
  assert.equal(win.hidden, 1);

  const linuxWin = makeWindow();
  const detachLinux = attachMinimizeToTray(linuxWin, { available: true }, { platform: 'linux' });
  const ev4 = event();
  linuxWin.emit('minimize', ev4);
  assert.equal(ev4.prevented, false);
  assert.equal(linuxWin.hidden, 0);
  detachLinux();

  const unavailableWin = makeWindow();
  attachMinimizeToTray(unavailableWin, { available: false }, { platform: 'win32' });
  const ev5 = event();
  unavailableWin.emit('minimize', ev5);
  assert.equal(ev5.prevented, false);
  assert.equal(unavailableWin.hidden, 0);
});

test('main.mjs wires tray lifecycle without intercepting the close button', () => {
  const main = read('desktop/main.mjs');
  const tray = read('desktop/tray.mjs');

  assert.match(main, /import \{ attachMinimizeToTray, createTrayController \} from '\.\/tray\.mjs';/);
  assert.match(main, /const \{ app, BrowserWindow, Menu, Tray, dialog, ipcMain/);
  assert.match(main, /trayController = createTrayController\(\{[\s\S]*?Tray,[\s\S]*?Menu,[\s\S]*?onRestore: \(\) => restoreMainWindow\(\),[\s\S]*?onOpenAccounts: \(\) => openAccountsWindow\(\),[\s\S]*?onQuit: \(\) => app\.quit\(\),/);
  assert.match(main, /attachMinimizeToTray\(mainWindow, trayController\)/);
  assert.match(main, /function restoreMainWindow\(\)/);
  assert.match(main, /if \(mainWindow\.isMinimized\(\)\) mainWindow\.restore\(\)/);
  assert.match(main, /app\.on\('second-instance', \(\) => \{\s*restoreMainWindow\(\);/);
  assert.match(main, /app\.on\('window-all-closed', \(\) => \{\s*app\.quit\(\);/);
  assert.match(main, /app\.on\('will-quit', \(\) => \{\s*trayController\?\.destroy\(\);/);
  assert.doesNotMatch(main, /mainWindow\.on\(['"]close['"]/);
  assert.doesNotMatch(main, /mainWindow\.on\(['"]minimize['"]/);

  assert.match(tray, /new Tray\(iconPath\)/);
  assert.match(tray, /tray\.setContextMenu\(menu\)/);
  assert.match(tray, /tray\.on\('click'/);
assert.match(tray, /label: currentLabels\.restore/);
assert.match(tray, /label: currentLabels\.accounts/);
assert.match(tray, /label: currentLabels\.quit/);
assert.match(tray, /updateLabels\(nextLabels\)/);
});
