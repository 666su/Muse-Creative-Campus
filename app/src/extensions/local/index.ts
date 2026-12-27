import { renderOffice, bindOffice } from "../../office";
import { cloudOfficeFrameUrl } from "../../office-cloud-url";
import { renderNativeWorkerPanel, bindNativeWorkerPanel } from "../../office-native-panel";
import type {
  DesktopExtension,
  DesktopExtensionContext,
  DesktopExtensionTab,
} from "../index";

/**
 * Local extension: embeds the self-hosted Multi-Agent Command Center control
 * plane (tasks / DSH execution / approvals / artifacts) as a full-width tab.
 *
 * The account management experience (left platform rail, account list,
 * per-account proxy/timezone/cookies, embedded native web pages) stays the
 * original 叠号 implementation. This tab only adds the "command center" side.
 */

const KEY_URL = "mcc.commandCenter.url";
const KEY_TOKEN = "mcc.commandCenter.token";
const DEFAULT_URL = "http://YOUR_SERVER/";

let showConfig = false;
let showOffice = false;
let showCloudOffice = false;
let showNativeWorker = false;
let cloudOfficeBridgeCtx: DesktopExtensionContext | null = null;
let cloudOfficeBridgeBound = false;
const CLOUD_OFFICE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getUrl(): string {
  try {
    return (localStorage.getItem(KEY_URL) || DEFAULT_URL).trim() || DEFAULT_URL;
  } catch {
    return DEFAULT_URL;
  }
}

function getToken(): string {
  try {
    return (localStorage.getItem(KEY_TOKEN) || "").trim();
  } catch {
    return "";
  }
}

function buildFrameUrl(): string {
  const base = getUrl().replace(/\/+$/, "");
  const token = getToken();
  if (!token) return base;
  return `${base}/?token=${encodeURIComponent(token)}`;
}

function bindCloudOfficeBridge(ctx: DesktopExtensionContext): void {
  cloudOfficeBridgeCtx = ctx;
  if (cloudOfficeBridgeBound || typeof window === "undefined") return;
  cloudOfficeBridgeBound = true;
  window.addEventListener("message", (event) => {
    if (!showCloudOffice) return;
    const frame = document.querySelector<HTMLIFrameElement>("#mcc-cc-frame");
    if (!frame || !frame.contentWindow || event.source !== frame.contentWindow) return;
    let officeOrigin = "";
    try {
      officeOrigin = new URL(getUrl()).origin;
    } catch {
      return;
    }
    if (!officeOrigin || officeOrigin === "null" || event.origin !== officeOrigin) return;
    const data = event.data as
      | { type?: unknown; providerId?: unknown; accountUuid?: unknown }
      | null
      | undefined;
    if (!data || typeof data !== "object" || data.type !== "mcc:open-account") return;
    if (typeof data.providerId !== "string" || typeof data.accountUuid !== "string") return;
    if (!data.providerId.trim() || data.providerId.length > 64 || !CLOUD_OFFICE_UUID_RE.test(data.accountUuid)) return;
    const current = cloudOfficeBridgeCtx;
    if (!current) return;
    const openAccount = current.openOfficeAccount;
    if (!openAccount) {
      current.showToast(current.t("无法打开该账号会话"));
      return;
    }
    void Promise.resolve(openAccount({ providerId: data.providerId, uuid: data.accountUuid }))
      .then((ok) => {
        if (ok === false) current.showToast(current.t("无法打开该账号会话"));
      })
      .catch(() => {
        current.showToast(current.t("无法打开该账号会话"));
      });
  });
}

function configPanel(ctx: DesktopExtensionContext): string {
  const esc = ctx.escapeHtml;
  return `
    <div style="max-width:720px;margin:24px auto;padding:22px;background:#161a22;border:1px solid #2a3342;border-radius:14px;color:#e6edf5;font:14px/1.6 'Segoe UI','Microsoft YaHei',sans-serif;">
      <div style="font-size:18px;font-weight:700;margin-bottom:6px;">连接指挥中心</div>
      <div style="color:#8b97a8;font-size:12px;margin-bottom:16px;">
        填入 VPS 控制面的地址和配对令牌。令牌在服务器 /etc/mcc/mcc.env 的 MCC_TOKEN。
      </div>
      <label style="display:block;color:#8b97a8;font-size:12px;margin:10px 0 4px;">服务器地址</label>
      <input id="mcc-cc-url" value="${esc(getUrl())}" placeholder="http://YOUR_SERVER/" style="width:100%;box-sizing:border-box;background:#0f141b;border:1px solid #2a3342;border-radius:8px;padding:9px 10px;color:#e6edf5;font:inherit;" />
      <label style="display:block;color:#8b97a8;font-size:12px;margin:14px 0 4px;">配对令牌</label>
      <input id="mcc-cc-token" type="password" value="${esc(getToken())}" placeholder="MCC_TOKEN" style="width:100%;box-sizing:border-box;background:#0f141b;border:1px solid #2a3342;border-radius:8px;padding:9px 10px;color:#e6edf5;font:inherit;" />
      <div style="display:flex;gap:8px;margin-top:18px;">
        <button id="mcc-cc-save" type="button" style="flex:1;padding:9px 14px;border:none;border-radius:8px;background:linear-gradient(135deg,#5b8cff,#7c5cff);color:#fff;font:inherit;font-weight:600;cursor:pointer;">保存并连接</button>
        <button id="mcc-cc-cancel" type="button" style="padding:9px 14px;border:1px solid #2a3342;border-radius:8px;background:#1c222c;color:#e6edf5;font:inherit;cursor:pointer;">取消</button>
      </div>
    </div>`;
}

const tab: DesktopExtensionTab = {
  id: "command-center",
  label: () => "指挥中心",
  railLabel: () => "指挥中心",
  railIconSvg: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10"/><circle cx="18" cy="18" r="2.2"/></svg>`,
  searchPlaceholder: () => "搜索任务…",
  plusTitle: () => "连接设置",
  hidesNativeWebview: true,
  fullWidthStage: true,
  renderList: () => "",
  renderStage: (ctx) => {
    const navBtn = "width:auto;padding:0 10px;white-space:nowrap;flex:0 0 auto;";
    const navigation = `<div style="display:flex;gap:8px;padding:6px 4px;flex-wrap:wrap;align-items:center;"><button type="button" id="mcc-cc-office-toggle" class="ghost-icon-btn" style="${navBtn}">${showOffice ? "任务中心" : "本地办公室"}</button><button type="button" id="mcc-cc-cloud-office" class="ghost-icon-btn" style="${navBtn}">${showCloudOffice ? "任务中心" : "云端3D办公室"}</button><button type="button" id="mcc-native-worker-toggle" class="ghost-icon-btn" style="${navBtn}">${showNativeWorker ? "任务中心" : "Muse 执行端"}</button></div>`;
    if (showNativeWorker) return navigation + renderNativeWorkerPanel(ctx.snapshot,ctx.escapeHtml);
    if (showOffice) return navigation + renderOffice(ctx.snapshot);
    if (showConfig || !getToken()) return navigation + configPanel(ctx);
    const esc = ctx.escapeHtml;
    const cloudUrl=showCloudOffice ? cloudOfficeFrameUrl(getUrl(),getToken(),window.location.origin) : null;
    if (showCloudOffice && !cloudUrl) return navigation + '<p>云端办公室要求配置 HTTPS 地址及配对令牌（本机回环 HTTP 仅供测试）。请从任务中心打开连接设置。</p>';
    const url = esc(cloudUrl ?? buildFrameUrl());
    const host = esc(getUrl());
    return navigation + `
      <div style="display:flex;flex-direction:column;height:100%;min-height:70vh;gap:8px;">
        <div style="display:flex;align-items:center;gap:10px;padding:2px 4px;">
          <span style="font-weight:700;">指挥中心</span>
          <span style="color:#8b97a8;font-size:12px;">${host}</span>
          <span style="flex:1;"></span>
          <button id="mcc-cc-config" type="button" style="padding:5px 10px;border:1px solid #2a3342;border-radius:7px;background:#1c222c;color:#e6edf5;font:12px/1.4 inherit;cursor:pointer;">连接设置</button>
        </div>
        <iframe id="mcc-cc-frame" src="${url}" title="Multi-Agent Command Center" referrerpolicy="no-referrer" style="flex:1;width:100%;min-height:68vh;border:0;border-radius:12px;background:#0e1117;"></iframe>
      </div>`;
  },
  onPlusClick: (ctx) => {
    showOffice = false;
    showCloudOffice = false;
    showNativeWorker = false;
    showConfig = true;
    ctx.rerender();
  },
};

const extension: DesktopExtension = {
  id: "command-center",
  desktopTabs: [tab],
  preservedInputIds: ["mcc-office-draft", "mcc-office-search"],
  bindEvents(ctx) {
    bindCloudOfficeBridge(ctx);
    document.querySelector("#mcc-cc-office-toggle")?.addEventListener("click", () => {
      showOffice = !showOffice;
      showCloudOffice = false;
      showNativeWorker = false;
      ctx.rerender();
    });
    document.querySelector("#mcc-cc-cloud-office")?.addEventListener("click", () => {
      showCloudOffice = !showCloudOffice;
      showOffice = false;
      showNativeWorker = false;
      ctx.rerender();
    });
    document.querySelector("#mcc-native-worker-toggle")?.addEventListener("click", () => {
      showNativeWorker = !showNativeWorker;showOffice=false;showCloudOffice=false;ctx.rerender();
    });
    if (showNativeWorker) bindNativeWorkerPanel(getUrl(), ctx.sendOfficeMessage);
    if (ctx.sendOfficeMessage) bindOffice(ctx.snapshot, ctx.rerender, ctx.sendOfficeMessage, ctx.openOfficeGroup);
    const save = document.querySelector<HTMLButtonElement>("#mcc-cc-save");
    save?.addEventListener("click", () => {
      const url = (document.querySelector<HTMLInputElement>("#mcc-cc-url")?.value || "").trim() || DEFAULT_URL;
      const token = (document.querySelector<HTMLInputElement>("#mcc-cc-token")?.value || "").trim();
      try {
        localStorage.setItem(KEY_URL, url);
        localStorage.setItem(KEY_TOKEN, token);
      } catch {
        /* ignore */
      }
      showConfig = false;
      ctx.rerender();
    });
    document.querySelector<HTMLButtonElement>("#mcc-cc-cancel")?.addEventListener("click", () => {
      showConfig = false;
      ctx.rerender();
    });
    document.querySelector<HTMLButtonElement>("#mcc-cc-config")?.addEventListener("click", () => {
      showConfig = true;
      ctx.rerender();
    });
  },
};

export default extension;
