// Desktop-side bridge for campus member conversations.
//
// The bridge never guesses an account by display name. It verifies the supplied
// Worker Token against /api/office/worker/self and requires the returned
// providerId + accountUuid to equal the locally selected account. Requests are
// leased from the campus backend with that same Worker Token and sent through
// the existing sendOfficeDirectMessage / direct-chat path. No cookie, admin
// token, or account UUID is ever sent to the campus page.

export type CampusChatBridgeStatus = "idle" | "connecting" | "connected" | "error" | "stopped";
export type CampusChatAccount = { providerId: string; uuid: string };
export type CampusChatSend = (member: CampusChatAccount, content: string) => Promise<boolean>;
export type CampusChatOpen = (account: CampusChatAccount) => Promise<boolean> | boolean;

export interface CampusChatBridgeOptions {
  server: string;
  workerToken: string;
  account: CampusChatAccount;
  sendDirectMessage: CampusChatSend;
  openCloudChat?: CampusChatOpen;
  authorizeLocalAccount?: (account: CampusChatAccount) => Promise<boolean> | boolean;
  instanceId?: string;
  pollMs?: number;
  fetchImpl?: typeof fetch;
  onStatus?: (status: CampusChatBridgeStatus, detail?: string) => void;
}

export interface CampusChatBridgeIdentity {
  memberId: string;
  officeKey: string;
  name: string;
  providerId: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[a-f0-9]{64}$/;
const OFFICE_KEY_RE = /^muse_[0-9a-f]{24}$/;

function checkedBase(server: string, workerToken: string): URL {
  if (!TOKEN_RE.test(workerToken)) throw new Error("要求单账号 Worker Token");
  const url = new URL(server);
  const loopback = ["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname);
  if (url.username || url.password || url.hash || url.search || url.pathname.replace(/\/+$/, "") ||
      !(url.protocol === "https:" || (url.protocol === "http:" && loopback))) {
    throw new Error("要求 HTTPS 根地址（本机回环 HTTP 仅限 127.0.0.1/localhost）");
  }
  return url;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error("aborted")); return; }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export class CampusChatBridge {
  public status: CampusChatBridgeStatus = "idle";
  public identity?: CampusChatBridgeIdentity;
  public stopped = false;
  private readonly base: URL;
  private readonly workerToken: string;
  private readonly account: CampusChatAccount;
  private readonly sendDirectMessage: CampusChatSend;
  private readonly openCloudChat?: CampusChatBridgeOptions["openCloudChat"];
  private readonly authorizeLocalAccount?: CampusChatBridgeOptions["authorizeLocalAccount"];
  private readonly instanceId: string;
  private readonly pollMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly onStatus?: CampusChatBridgeOptions["onStatus"];
  private readonly abort = new AbortController();
  private working = false;

  constructor(options: CampusChatBridgeOptions) {
    const providerId = String(options.account?.providerId ?? "").trim();
    const uuid = String(options.account?.uuid ?? "").trim().toLowerCase();
    if (providerId !== "muse") throw new Error("园区对话桥当前仅支持已绑定的 Muse 单聊");
    if (!UUID_RE.test(uuid)) throw new Error("无效的本机 Muse 账号 UUID");
    if (typeof options.sendDirectMessage !== "function") throw new Error("缺少已有单聊发送能力");
    this.base = checkedBase(String(options.server ?? ""), String(options.workerToken ?? ""));
    this.workerToken = String(options.workerToken);
    this.account = { providerId, uuid };
    this.sendDirectMessage = options.sendDirectMessage;
    this.openCloudChat = options.openCloudChat;
    this.authorizeLocalAccount = options.authorizeLocalAccount;
    this.instanceId = options.instanceId || crypto.randomUUID();
    this.pollMs = Math.min(60_000, Math.max(2_000, Math.trunc(options.pollMs ?? 5_000)));
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.onStatus = options.onStatus;
  }

  private setStatus(status: CampusChatBridgeStatus, detail?: string): void {
    if (this.status === status) return;
    this.status = status;
    this.onStatus?.(status, detail);
  }

  private async request<T>(path: string, body?: Record<string, unknown>): Promise<T> {
    if (!path.startsWith("/api/")) throw new Error("无效的园区请求路径");
    if (this.abort.signal.aborted) throw new Error("园区对话桥已停止");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    const onAbort = () => controller.abort();
    this.abort.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await this.fetchImpl(new URL(path, this.base), {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: "Bearer " + this.workerToken,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal: controller.signal,
      });
      const text = await response.text();
      let data: unknown = null;
      try { data = text ? JSON.parse(text) : null; } catch { /* handled below */ }
      if (!response.ok) {
        const error = new Error("园区对话桥请求失败 " + response.status) as Error & { status?: number };
        error.status = response.status;
        throw error;
      }
      if (!data || typeof data !== "object") throw new Error("园区对话桥返回了无效响应");
      return data as T;
    } finally {
      clearTimeout(timer);
      this.abort.signal.removeEventListener("abort", onAbort);
    }
  }

  async connect(): Promise<CampusChatBridgeIdentity> {
    if (this.stopped) throw new Error("园区对话桥已停止");
    this.setStatus("connecting");
    if (this.authorizeLocalAccount && !(await this.authorizeLocalAccount(this.account))) {
      throw new Error("本机账号未登录或未授权");
    }
    const identity = await this.request<Record<string, unknown>>("/api/office/worker/self");
    const providerId = String(identity.providerId ?? "");
    const accountUuid = String(identity.accountUuid ?? identity.museUuid ?? "").toLowerCase();
    if (providerId !== this.account.providerId || accountUuid !== this.account.uuid) {
      throw new Error("Worker Token 与所选本机账号不匹配");
    }
    const memberId = String(identity.id ?? "");
    const officeKey = String(identity.officeKey ?? "");
    if (!memberId || !OFFICE_KEY_RE.test(officeKey)) {
      throw new Error("Worker Token 返回了无效的成员身份");
    }
    this.identity = {
      memberId,
      officeKey,
      name: String(identity.name ?? ""),
      providerId,
    };
    this.setStatus("connected");
    return this.identity;
  }

  private async complete(requestId: string, state: "delivered" | "failed", errorCode: string | null): Promise<void> {
    const body: Record<string, unknown> = { instanceId: this.instanceId, state };
    if (errorCode) body.errorCode = errorCode;
    await this.request(`/api/campus/org/chat/bridge/complete/${encodeURIComponent(requestId)}`, body);
  }

  private async completeOpen(requestId: string, state: "opened" | "failed", errorCode: string | null): Promise<void> {
    const body: Record<string, unknown> = { instanceId: this.instanceId, state };
    if (errorCode) body.errorCode = errorCode;
    await this.request(`/api/campus/org/chat/bridge/open/complete/${encodeURIComponent(requestId)}`, body);
  }

  async tick(): Promise<{ claimed: number; delivered: number; failed: number; opened: number; openFailed: number }> {
    const result = { claimed: 0, delivered: 0, failed: 0, opened: 0, openFailed: 0 };
    if (this.stopped || !this.identity || this.working) return result;
    this.working = true;
    try {
      await this.request("/api/campus/org/chat/bridge/presence", { instanceId: this.instanceId });
      const lease = await this.request<{ items?: Array<Record<string, unknown>> }>(
        "/api/campus/org/chat/bridge/claim",
        { instanceId: this.instanceId, limit: 4 },
      );
      const items = Array.isArray(lease.items) ? lease.items : [];
      result.claimed = items.length;
      for (const item of items) {
        if (this.stopped) break; // unacknowledged leases become uncertain, never re-sent automatically
        const requestId = String(item.id ?? "");
        if (!requestId) continue;
        if (String(item.memberId ?? "") !== this.identity.memberId ||
            String(item.providerId ?? "") !== this.identity.providerId) {
          await this.complete(requestId, "failed", "binding_mismatch");
          result.failed += 1;
          continue;
        }
        let delivered = false;
        let errorCode = "desktop_send_failed";
        try {
          if (this.authorizeLocalAccount && !(await this.authorizeLocalAccount(this.account))) {
            errorCode = "local_account_unavailable";
          } else {
            delivered = await this.sendDirectMessage(
              { providerId: this.account.providerId, uuid: this.account.uuid },
              String(item.content ?? ""),
            ) === true;
          }
        } catch {
          delivered = false;
          errorCode = "desktop_send_failed";
        }
        await this.complete(requestId, delivered ? "delivered" : "failed", delivered ? null : errorCode);
        if (delivered) result.delivered += 1; else result.failed += 1;
      }
      // "Open cloud chat" requests: switch the desktop to this verified account
      // so the member's real Muse cloud chat page is shown. Older backends
      // without this route (404) are tolerated.
      let openItems: Array<Record<string, unknown>> = [];
      try {
        const openLease = await this.request<{ items?: Array<Record<string, unknown>> }>(
          "/api/campus/org/chat/bridge/open/claim",
          { instanceId: this.instanceId, limit: 2 },
        );
        openItems = Array.isArray(openLease.items) ? openLease.items : [];
      } catch (error) {
        if ((error as { status?: number })?.status !== 404) throw error;
      }
      for (const item of openItems) {
        if (this.stopped) break;
        const requestId = String(item.id ?? "");
        if (!requestId) continue;
        if (String(item.memberId ?? "") !== this.identity.memberId ||
            String(item.providerId ?? "") !== this.identity.providerId) {
          await this.completeOpen(requestId, "failed", "binding_mismatch");
          result.openFailed += 1;
          continue;
        }
        let opened = false;
        let errorCode = "desktop_open_failed";
        try {
          if (this.authorizeLocalAccount && !(await this.authorizeLocalAccount(this.account))) {
            errorCode = "local_account_unavailable";
          } else if (!this.openCloudChat) {
            errorCode = "open_unsupported";
          } else {
            opened = (await this.openCloudChat({
              providerId: this.account.providerId,
              uuid: this.account.uuid,
            })) === true;
          }
        } catch {
          opened = false;
          errorCode = "desktop_open_failed";
        }
        await this.completeOpen(requestId, opened ? "opened" : "failed", opened ? null : errorCode);
        if (opened) result.opened += 1; else result.openFailed += 1;
      }
    } finally {
      this.working = false;
    }
    return result;
  }

  async run(): Promise<void> {
    if (this.stopped) return;
    try {
      await this.connect();
    } catch (error) {
      this.setStatus("error", error instanceof Error ? error.message : "连接失败");
      this.stopped = true;
      return;
    }
    while (!this.stopped) {
      try {
        await this.tick();
        if (!this.stopped) this.setStatus("connected");
      } catch (error) {
        if (!this.stopped) this.setStatus("error", error instanceof Error ? error.message : "请求失败");
      }
      if (this.stopped) break;
      try {
        await sleep(this.pollMs, this.abort.signal);
      } catch {
        break;
      }
    }
    this.setStatus("stopped");
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.abort.abort();
    this.setStatus("stopped");
  }
}
