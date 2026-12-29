// System tray integration for the Electron desktop shell.
//
// Windows convention: minimizing the main window hides it to the notification
// area while the campus services and every account browser window keep
// running. If Electron's Tray cannot be created (missing/invalid icon or a
// Tray API failure), the controller reports `available: false` and the main
// window falls back to the normal taskbar minimize behaviour.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TRAY_TOOLTIP = 'Muse Creative Campus';
export const TRAY_MINIMIZE_HINT = '已最小化到系统托盘。点击托盘图标，或再次打开桌面快捷方式即可恢复。';
export const TRAY_MINIMIZE_HINT_EN = 'Minimized to the system tray. Click the tray icon, or open the desktop shortcut again, to restore.';
export const TRAY_MENU_LABELS = Object.freeze({
  restore: '打开园区',
  accounts: '账号管理',
  quit: '退出',
  hint: TRAY_MINIMIZE_HINT,
});

let activeController = null;

export function defaultTrayIconPath() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'build', 'icon.ico');
}

export function getActiveTrayController() {
  return activeController;
}

export function createTrayController({
  Tray,
  Menu,
  labels = TRAY_MENU_LABELS,
  iconPath = defaultTrayIconPath(),
  onRestore,
  onOpenAccounts,
  onQuit,
  logger = console,
} = {}) {
  let tray = null;
  let menu = null;
  let currentLabels = { ...TRAY_MENU_LABELS, ...(labels || {}) };
  let destroyed = false;
  let hintShown = false;

  const invoke = (fn, label) => {
    if (typeof fn !== 'function') return;
    try {
      fn();
    } catch (error) {
      try {
        logger?.error?.(`[desktop] tray action failed (${label}):`, error?.message || error);
      } catch { /* ignore logging failures */ }
    }
  };

  try {
    if (typeof Tray !== 'function') throw new Error('Electron Tray API unavailable');
    if (!Menu || typeof Menu.buildFromTemplate !== 'function') {
      throw new Error('Electron Menu API unavailable');
    }
    if (!iconPath || !fs.existsSync(iconPath)) {
      throw new Error(`tray icon not found: ${iconPath || '(empty path)'}`);
    }
    const stat = fs.statSync(iconPath);
    if (!stat.isFile() || stat.size <= 0) {
      throw new Error(`tray icon is not a readable file: ${iconPath}`);
    }
    tray = new Tray(iconPath);
    menu = Menu.buildFromTemplate([
      { label: currentLabels.restore, click: () => invoke(onRestore, 'restore') },
      { label: currentLabels.accounts, click: () => invoke(onOpenAccounts, 'accounts') },
      { type: 'separator' },
      { label: currentLabels.quit, click: () => invoke(onQuit, 'quit') },
    ]);
    if (typeof tray.setToolTip === 'function') tray.setToolTip(TRAY_TOOLTIP);
    if (typeof tray.setContextMenu === 'function') tray.setContextMenu(menu);
    if (typeof tray.on === 'function') {
      tray.on('click', () => invoke(onRestore, 'click'));
      tray.on('double-click', () => invoke(onRestore, 'double-click'));
    }
  } catch (error) {
    try {
      tray?.destroy?.();
    } catch { /* ignore */ }
    tray = null;
    menu = null;
    try {
      logger?.warn?.(`[desktop] tray unavailable; minimize stays in taskbar: ${error?.message || error}`);
    } catch { /* ignore logging failures */ }
  }

  const controller = {
    get available() {
      return Boolean(tray) && !destroyed;
    },
    get tray() {
      return tray;
    },
    get menu() {
      return menu;
    },
    updateLabels(nextLabels) {
      if (destroyed || !tray || typeof Menu?.buildFromTemplate !== 'function') return false;
      try {
        currentLabels = { ...TRAY_MENU_LABELS, ...(nextLabels || {}) };
        menu = Menu.buildFromTemplate([
          { label: currentLabels.restore, click: () => invoke(onRestore, 'restore') },
          { label: currentLabels.accounts, click: () => invoke(onOpenAccounts, 'accounts') },
          { type: 'separator' },
          { label: currentLabels.quit, click: () => invoke(onQuit, 'quit') },
        ]);
        if (typeof tray.setContextMenu === 'function') tray.setContextMenu(menu);
        return true;
      } catch (error) {
        try {
          logger?.warn?.(`[desktop] tray label update failed: ${error?.message || error}`);
        } catch { /* ignore */ }
        return false;
      }
    },
    iconPath,
    showMinimizedHint() {
      if (!tray || destroyed || hintShown) return false;
      hintShown = true;
      try {
        if (typeof tray.displayBalloon !== 'function') return false;
        tray.displayBalloon({
          iconType: 'info',
          title: TRAY_TOOLTIP,
          content: currentLabels.hint || TRAY_MINIMIZE_HINT,
          noSound: true,
        });
        return true;
      } catch {
        return false;
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      const current = tray;
      tray = null;
      menu = null;
      try {
        current?.destroy?.();
      } catch { /* ignore */ }
      if (activeController === controller) activeController = null;
    },
  };

  if (controller.available) activeController = controller;
  return controller;
}

export function attachMinimizeToTray(window, controller, { platform = process.platform } = {}) {
  if (!window || typeof window.on !== 'function') return () => {};
  if (platform !== 'win32' || !controller?.available) return () => {};
  const onMinimize = (event) => {
    if (!controller.available) return;
    event?.preventDefault?.();
    try {
      window.hide();
      controller.showMinimizedHint?.();
    } catch (error) {
      try {
        console.error('[desktop] hide-to-tray failed:', error?.message || error);
      } catch { /* ignore */ }
    }
  };
  window.on('minimize', onMinimize);
  return () => {
    try {
      window.removeListener?.('minimize', onMinimize);
    } catch { /* ignore */ }
  };
}
