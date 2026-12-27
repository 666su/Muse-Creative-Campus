# Muse Account Station Runner (fixed-IP browser station prototype)

Browser station runner for the [Muse Account Station](../README.md) control plane.

**One station = one shared account ↔ one isolated Chromium profile ↔ one fixed static egress IP.**
The runner pins *all* browser traffic to a single upstream static HTTP proxy through a local relay that has **no direct-connection code path**, verifies the real egress IP through that same relay before every heartbeat, and only heartbeats when the observed IP matches the station's `expectedIp`.

- Runtime: **Node.js 24** (tested with `v24.15.0`), native ESM.
- Dependencies: **zero** (no npm packages, no Playwright/Puppeteer).
- Platform target: Windows (Chrome or Edge); the relay/browser/test code is portable Node.
- Status: **runner prototype complete** (relay, IP guard, honest heartbeat, session polling, isolated browser lifecycle, local CDP/session descriptor, tests). Login/2FA automation and remote tunneling are intentionally **not** included.

---

## Quick start

```powershell
cd "D:\save_files\aDrive\DeepSeek Harness\Muse-Creative-Campus\account-station\runner"

# 1. Create a private config (ignored by .gitignore) from the example.
Copy-Item .\config.example.json .\config.json
notepad .\config.json   # fill stationId, token file, proxy URL, expectedIp, browser path, profileDir

# 2. Validate the config and print the secret-free summary.
D:\app\nodejs\node.exe .\src\cli.js check-config --config .\config.json

# 3. Verify the station's egress IP through the relay/static proxy (no browser, no heartbeat).
D:\app\nodejs\node.exe .\src\cli.js verify-ip --config .\config.json
# exit 0 = match, 3 = mismatch, 1 = upstream/check error

# 4. Run the station.
D:\app\nodejs\node.exe .\src\cli.js start --config .\config.json

# Tests (no real network, no real Chrome, no real credentials):
D:\app\nodejs\node.exe --test
```

`npm test` / `npm start` etc. also work via `package.json` (zero dependencies).

---

## Architecture

```
                       ┌───────────────────────────── station host ─────────────────────────────┐
                       │                                                                         │
  member / admin ──►   │  account-station control plane        (loopback 127.0.0.1:47820)        │
  (loopback/tunnel)    │      ▲  POST /api/stations/:id/heartbeat {observedIp, agentVersion}     │
                       │      │  GET  /api/stations/:id/session                                │
                       │      │                                                                  │
                       │  station runner (Node 24)                                               │
                       │   ├─ heartbeat loop (30s): verify egress IP first, then heartbeat       │
                       │   ├─ session loop (3s): poll lease → launch/close browser               │
                       │   ├─ pinned local relay  127.0.0.1:<localRelayPort>  (HTTP + CONNECT)   │
                       │   │      │  ONLY outbound path: upstream static proxy + Proxy-Authorization
                       │   │      ▼                                                              │
                       │   │   static residential/landing HTTP proxy (fixed exit IP) ◄── ip-check│
                       │   │      │                                                              │
                       │   │      ▼                                                              │
                       │   │   internet / Google                                                    │
                       │   │                                                                     │
                       │   ├─ ip-check client ──► local relay ──► upstream proxy ──► ipCheckUrl   │
                       │   └─ Chromium (isolated --user-data-dir, one profile per station)       │
                       │          --proxy-server=http://127.0.0.1:<localRelayPort>               │
                       │          --proxy-bypass-list=<-loopback>                                │
                       │          --remote-debugging-port=<port> on 127.0.0.1                    │
                       │          │                                                              │
                       │          └─ CDP 127.0.0.1:<port> + <stationDir>/session.json            │
                       │                    ▲                                                    │
                       │                    │ local desktop app connects while lease is active   │
                       └────────────────────┼────────────────────────────────────────────────────┘
                                            │
                                   local software on the same host
```

Data flow for a lease:

1. Runner verifies `ipCheckUrl` through `127.0.0.1:<relay>` → upstream static proxy → observed IP.
2. Only if `observedIp === expectedIp` does it `POST /api/stations/:id/heartbeat`.
3. Control plane verifies the station, promotes waiters, and members get a lease.
4. Runner polls `GET /api/stations/:id/session`; `state:"in_use"` → launches (or reuses, in `always` mode) the browser on the lease's behalf and publishes the CDP endpoint + session descriptor.
5. On `state:"free"` (release/expiry/revoke) the on-demand browser is closed and the descriptor removed. The profile directory is retained by default so Google login persists.

---

## Files

```
runner/
├── package.json                 ESM, zero dependencies, start/test scripts
├── .gitignore                   ignores config.json, tokens, profiles, locks, session.json, logs
├── config.example.json          template with placeholders only (no real secrets)
├── README.md
├── src/
│   ├── cli.js                   start | check-config | verify-ip | help | version
│   ├── config.js                JSON/env/CLI loading, validation, redacted summary
│   ├── log.js                   structured sanitized logger + URL endpoint sanitizer
│   ├── relay.js                 pinned local HTTP proxy → upstream static HTTP proxy (HTTP + CONNECT)
│   ├── ip-check.js              egress IP check through the relay (http and https/CONNECT+TLS)
│   ├── control-client.js        station heartbeat + session endpoints client
│   ├── browser.js               Chromium args, profile lock, spawn/CDP readiness/stop/wipe, session descriptor
│   └── runner.js                orchestrator: IP guard, heartbeat, session poll, lease→browser state machine
├── test-support/
│   └── helpers.js               local mock upstream proxy, targets, ip-check, control plane, CDP, fake browser/spawn
└── test/
    ├── config.test.js           9 tests
    ├── relay.test.js            10 tests
    ├── ip-check.test.js         8 tests
    ├── control-client.test.js   5 tests
    ├── browser.test.js          13 tests
    ├── runner.test.js           18 tests
    ├── cli.test.js              7 tests
    └── control-plane.integration.test.js   5 tests against the REAL control plane (`../../src/app.js`)
```

No control-plane source is modified by this runner or its tests.

---

## Configuration

Sources (lowest → highest precedence): **defaults < JSON config file < `MCC_*` environment variables < CLI flags**.
The JSON config file is selected with `--config <path>` or `MCC_RUNNER_CONFIG`. Relative paths resolve against the current working directory.

| Field | Env | Default | Notes |
| --- | --- | --- | --- |
| `stationId` | `MCC_STATION_ID` | *(required)* | `stn_<id>` |
| `stationToken` | `MCC_STATION_TOKEN` | *(required)* | Prefer `stationTokenFile` or env over `--station-token` (argv is visible to local processes). |
| `stationTokenFile` | `MCC_STATION_TOKEN_FILE` | — | File containing the station token; used when `stationToken` is not set. Trimmed. |
| `controlPlaneUrl` | `MCC_CONTROL_PLANE_URL` | *(required)* | `http://127.0.0.1:47820` (or an HTTPS/tunnel URL). No credentials/query. |
| `browserPath` | `MCC_BROWSER_PATH` | *(required for `start`/`check-config`)* | Path to `chrome.exe` / `msedge.exe`. |
| `profileDir` | `MCC_PROFILE_DIR` | `%LOCALAPPDATA%\Muse-Account-Station\runner\<stationId>\profile` (fallback `~/.muse-account-station/...`) | Dedicated `--user-data-dir`. Never share between stations. |
| `localRelayPort` | `MCC_LOCAL_RELAY_PORT` | `0` (ephemeral) | Loopback port for the pinned relay. Set a fixed port (e.g. `47830`) for real stations; the actual port is passed to Chrome. |
| `upstreamProxyUrl` | `MCC_UPSTREAM_PROXY_URL` | *(required)* | Only `http://[user:pass@]host:port` static HTTP proxies. HTTPS/SOCKS rejected as "not supported yet". |
| `expectedIp` | `MCC_EXPECTED_IP` | *(required)* | Public IPv4 matching the control plane's `expectedIp` (documentation ranges allowed for offline tests). |
| `ipCheckUrl` | `MCC_IP_CHECK_URL` | `https://api.ipify.org?format=json` | `http`/`https`; JSON `{ip}` / `{origin}` or plain-text IP response. |
| `heartbeatIntervalMs` | `MCC_HEARTBEAT_INTERVAL_MS` | `30000` | Allowed `10..240000` (4 min cap leaves margin under the control plane's 5 min freshness window). |
| `sessionPollIntervalMs` | `MCC_SESSION_POLL_INTERVAL_MS` | `3000` | Allowed `10..60000`. |
| `remoteDebuggingPort` | `MCC_REMOTE_DEBUGGING_PORT` | `9222` | CDP on `127.0.0.1` only. Must differ from `localRelayPort` when the latter is fixed. |
| `browserMode` | `MCC_BROWSER_MODE` | `on-demand` | `on-demand` (launch on lease, close on release) or `always` (keep one browser running while healthy). |
| `onReleaseProfile` | `MCC_ON_RELEASE_PROFILE` | `retain` | `retain` keeps cookies/login in the profile; `wipe` deletes the profile directory after the browser closes on lease end. |
| `headless` | `MCC_HEADLESS` | `false` | Adds `--headless=new`. |
| `initialUrl` | `MCC_INITIAL_URL` | `about:blank` | Last Chrome argument. |
| `browserStartTimeoutMs` | `MCC_BROWSER_START_TIMEOUT_MS` | `15000` | Max wait for the CDP endpoint after spawn. |
| `browserStopTimeoutMs` | `MCC_BROWSER_STOP_TIMEOUT_MS` | `5000` | Max wait for the process to exit after kill. |
| `verifyTimeoutMs` | `MCC_VERIFY_TIMEOUT_MS` | `10000` | Timeout for the IP check through the relay. |
| `requestTimeoutMs` | `MCC_REQUEST_TIMEOUT_MS` | `5000` | Control plane HTTP request timeout. |
| `logLevel` | `MCC_LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error`. |
| `extraBrowserArgs` | `MCC_EXTRA_BROWSER_ARGS` (JSON array) | `[]` | May not override proxy/profile/debugging/feature flags (`--proxy-server*`, `--proxy-pac-url`, `--proxy-bypass-list`, `--no-proxy-server`, `--user-data-dir*`, `--remote-debugging-*`, `--host-resolver-rules*`, `--disable-features*`, `--enable-features*`). |
| `lockPath` | `MCC_LOCK_PATH` | `<profileDir>.lock` | Exclusive profile lock (stale locks from dead PIDs are removed). |
| `sessionDescriptorPath` | `MCC_SESSION_DESCRIPTOR_PATH` | `<profileDir parent>/session.json` | Local handoff file for the desktop app; removed when no lease is active. |

`check-config` prints `redactedConfig`: station token → `[redacted]`, proxy URL → `http://[redacted]@host:port`, `ipCheckUrl` → scheme/host/path only (query stripped).

---

## Fixed-IP guarantees

### 1. Pinned egress relay (`src/relay.js`)

- Listens on **`127.0.0.1`** only; rejects non-loopback clients (403).
- **Only outbound path:** the upstream proxy `host:port`. There is no code path that connects to a target directly.
- **HTTP**: accepts absolute-form requests (`GET http://host/path`), strips hop-by-hop headers, sets `Host`, adds the upstream `Proxy-Authorization: Basic …` computed from the configured proxy URL, replaces any browser-supplied `Proxy-Authorization`, and streams the response back. Upstream connect errors/timeouts → **502** (never direct). Upstream HTTP responses (including 407/500) are relayed transparently.
- **HTTPS/wss**: handles `CONNECT host:port`; opens a `CONNECT` to the upstream proxy with `Proxy-Authorization`. Only upstream status **200** becomes a tunnel. Upstream failure, timeout, 407, or any non-200 → **502** and both sockets are closed; the target is never contacted directly.
- **Origin-form** requests (not proxy-style) → 400. Plain `ws://` HTTP Upgrade → 501 (`wss://` works through CONNECT).
- `relay.close()` destroys active tunnels and stops listening (used on halt/shutdown).

### 2. Browser flags (`src/browser.js`, `buildBrowserArgs`)

Chrome/Edge is launched with:

```
--user-data-dir=<profileDir>
--remote-debugging-port=<remoteDebuggingPort>
--remote-debugging-address=127.0.0.1
--proxy-server=http://127.0.0.1:<relayPort>
--proxy-bypass-list=<-loopback>          # nothing (not even localhost) bypasses the relay
--no-first-run
--no-default-browser-check
--disable-quic
--force-webrtc-ip-handling-policy=disable_non_proxied_udp
--disable-features=Quic,DnsOverHttps,Translate,MediaRouter,OptimizationHints,InterestFeedContentSuggestions,AutofillServerCommunication
--disable-background-networking
--disable-component-update
--disable-sync
--disable-default-apps
--disable-domain-reliability
--disable-client-side-phishing-detection
--disable-breakpad
--disable-extensions
--no-pings
--metrics-recording-only
--dns-prefetch-disable
[--headless=new] [extraBrowserArgs...] <initialUrl>
```

Before spawning, the runner refuses to start if the remote debugging port is already bound (`remote_debugging_port_in_use`) so a foreign CDP endpoint can never be mistaken for this station's browser.

### 3. IP verification before every heartbeat (`src/ip-check.js` + `src/runner.js`)

- The runner requests `ipCheckUrl` **through the local relay** (HTTP absolute-form, or CONNECT + TLS with normal certificate verification for `https://`). It never calls the IP-check service directly.
- Outcomes:
  - `match` (`observedIp === expectedIp`) → heartbeat `{observedIp, agentVersion:"0.1.0"}`.
  - `mismatch` → **no heartbeat at all** (not even the mismatched IP); log `ip.mismatch`, halt, close browser + relay, **exit code 3**.
  - `error` (upstream down/407/timeout/TLS/parse/non-200) → **no heartbeat**; log `ip.verify_failed` (`heartbeatSkipped:true`), stay `verifying`/`degraded`, retry on the next heartbeat tick. Once the control plane's 5 min freshness window lapses, the station becomes non-assignable automatically.
- Control-plane responses:
  - `200 verified:true` → `healthy`, `lastVerifiedAt`/`lastHeartbeatAt` updated.
  - `409 ip_mismatch` → halt, close browser + relay, **exit 4** (control plane has already blocked the station/revoked its lease).
  - `409 station_blocked` / `409 station_disabled` → halt, close browser + relay, **exit 5 / 6**; never self-recovers (admin reset + runner restart is required).
  - `400/401/403/404` → halt, **exit 2**.
  - Network error / 5xx → no state change to healthy; log `heartbeat.failed`, retry next tick.
- **Honesty rule:** `observedIp` is only ever sent when the fresh through-relay check matched `expectedIp`. There is no cached-IP heartbeat, no "last known good" fallback, no alternate proxy.
- Heartbeat freshness: default 30 s; config rejects intervals above 240 s so the control plane's 5 min window cannot go stale under normal operation.

### 4. Session polling / blocked handling

`GET /api/stations/:id/session` is polled every `sessionPollIntervalMs` (and immediately after a heartbeat that reports assigned leases, while timer loops are active):

- `state:"in_use"` → mirror the lease; launch/reuse browser; write descriptor.
- `state:"free"` → clear lease; on-demand: close browser + remove descriptor; always: remove descriptor, keep browser.
- `station.status === "blocked"` / `"disabled"` observed in a session response → halt (exit 5/6), close browser + relay, remove descriptor.
- Session poll failures are logged (`session.poll_failed`) and retried; local lease expiry is still enforced from the last known `expiresAt` (server-time adjusted) so a browser is closed even if the control plane becomes unreachable.

### 5. Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Clean stop (SIGINT/SIGTERM) |
| 1 | Config/startup error (bad config, browser path, relay bind, etc.) |
| 2 | Control plane rejected the station/token/route (400/401/403/404) |
| 3 | Observed egress IP ≠ `expectedIp` (no heartbeat was sent) |
| 4 | Control plane answered `409 ip_mismatch` |
| 5 | Station blocked (heartbeat or session status) |
| 6 | Station disabled (heartbeat or session status) |

### Residual leaks / caveats (be honest with operators)

The relay + flags stop the *browser's web traffic* from leaving outside the static proxy, but no userspace-only setup can guarantee zero OS-level egress:

- **OS-level / non-browser traffic**: Chrome updater components, crash handlers, OS telemetry, other apps on the station host are not controlled by the relay. For a hard guarantee, add a host firewall rule that only allows egress from the station host to the upstream proxy IP:port (and the control plane if remote), and block all other outbound traffic including IPv6.
- **IPv6**: the upstream proxy is an IPv4 static proxy and `expectedIp` is IPv4. All browser requests go to `127.0.0.1:<relay>` → upstream proxy, regardless of target address family. However, any browser/OS background traffic that does not honor the proxy (or any other process on the host) could still use native IPv6 unless the firewall blocks it.
- **Chrome background services**: flags disable QUIC, DNS-over-HTTPS, DNS prefetch, sync, component updates, background networking, extensions, pings and breakpad, and WebRTC non-proxied UDP. Chrome is a large moving target; treat the flags as defense-in-depth, not a proof.
- **WebRTC**: `disable_non_proxied_udp` blocks non-proxied UDP candidates; proxied TCP candidates may still be used by the upstream proxy. Verify with a WebRTC leak test page in the real profile before production.
- **DNS**: with an HTTP proxy, hostnames are resolved by the upstream proxy; DoH/prefetch are disabled to reduce local DNS leakage, but the OS resolver could still be used by non-browser components.
- **Static proxy quality**: the fixed-IP guarantee ultimately depends on the proxy provider (sticky session / dedicated IP, no rotation, no fallback). If the provider rotates the exit IP, the runner observes a mismatch and halts (exit 3) instead of heartbeating.
- **Browser extensions**: disabled (`--disable-extensions`); do not remove that flag.
- **Local CDP exposure**: the CDP port binds `127.0.0.1` only and has **no authentication**. Any process/user on the same host can connect while the browser is running. OS account isolation/firewall is required for multi-user hosts; an authenticated local endpoint/tunnel is future work.

---

## Lease, browser lifecycle and cleanup policy

- **One browser/profile per station**: a lock file (`<profileDir>.lock`) records `{stationId, pid, startedAt}`. A live owner (including another manager in the same process) causes `profile_in_use`; stale locks from dead PIDs are removed. The browser is additionally guarded by Chrome's own `--user-data-dir` singleton.
- **`browserMode: "on-demand"` (default)**: browser starts when a lease becomes active and closes when the session returns to `free` (release, expiry, admin revoke) or when the local lease expiry passes. No browser process or CDP port while the station is idle.
- **`browserMode: "always"`**: one browser is launched after the first verified heartbeat and kept running across leases; the lease only controls the descriptor. This keeps the CDP endpoint warm but means tabs/history stay in the same browser between borrowers — only use with trusted members or pair with `onReleaseProfile:"wipe"`/external tab reset (tab reset is not implemented).
- **Profile retention**: `onReleaseProfile:"retain"` (default) keeps cookies/local storage so a Google login survives across leases (login itself is manual; see below). `onReleaseProfile:"wipe"` deletes the profile directory after the browser closes on lease end (and on shutdown while a lease is active), which destroys login state. Wipe is **not** performed on halt (IP mismatch/blocked/disabled) so evidence/login state is preserved for the operator; adjust manually if required.
- **No login/2FA automation**: the runner never types credentials, handles passwords, OTPs, CAPTCHAs or account recovery. A human (or a separate, out-of-scope automation) logs in inside the leased browser once; the profile retains the session for later borrowers.
- **Privacy tradeoff**: retained profiles mean borrower A's cookies/local storage are visible to borrower B (same Google account, shared by design). Site data from unrelated browsing in that profile is shared; if members must not see each other's non-account site data, use `onReleaseProfile:"wipe"` and re-login per lease, or add a future site-data cleanup step (not implemented).
- **Local handoff (desktop app)**:
  - CDP endpoint: `http://127.0.0.1:<remoteDebuggingPort>` (HTTP `/json/version`, `/json/list`; WebSocket `webSocketDebuggerUrl`). Connect with Playwright `chromium.connectOverCDP('http://127.0.0.1:<port>')` or any CDP client.
  - Session descriptor file `<stationDir>/session.json` (default `path.dirname(profileDir)/session.json`), written only while a lease is active and the browser is running, removed on release/halt/stop:

    ```json
    {
      "stationId": "stn_…",
      "leaseId": "lse_…",
      "memberId": "mem_…",
      "memberName": "…",
      "purpose": "…",
      "expiresAt": "2026-…Z",
      "cdpEndpoint": "http://127.0.0.1:9222",
      "browserPid": 12345,
      "profileDir": "…",
      "updatedAt": "2026-…Z"
    }
    ```

    It contains lease metadata and the CDP URL only — no station token, proxy credentials or account secrets. The desktop app should check `expiresAt` and re-read the file; there is no authenticated local endpoint yet (the CDP port is loopback-only).
- **Process cleanup**: on stop/halt the runner kills the browser process tree (`taskkill /pid <pid> /T /F` on Windows, `child.kill()` elsewhere), waits up to `browserStopTimeoutMs`, releases the lock, removes the descriptor, and closes the relay. Unexpected browser exits are reported to the runner; while a lease is active (or in `always` mode) the next session poll relaunches the browser.

---

## Control plane contract used

| Call | Auth | Body / response |
| --- | --- | --- |
| `POST /api/stations/:id/heartbeat` | `Bearer <stationToken>` | Body exactly `{observedIp, agentVersion}`. Handles 200 / 409 `ip_mismatch` / `station_blocked` / `station_disabled` / 401 / network errors as described above. |
| `GET /api/stations/:id/session` | `Bearer <stationToken>` | `{state:"free"\|"in_use", station:{id,label,service,status,assignable}, lease, serverTime}`. No secrets are expected or logged. |

The runner does **not** call admin/member endpoints and does not read `accountSecret`/`proxyUrl` from the control plane. Proxy credentials and the station token come from the runner's own local config/env/token file.

---

## Security notes

- **Secrets in**: `stationToken`, `upstreamProxyUrl` (may embed user/pass). Put them in `config.json` (ignored by `.gitignore`), environment variables, or a separate token file with OS ACLs. `config.example.json` contains placeholders only. `--station-token` on argv works but is visible in the process list — prefer env/file.
- **Secrets out**: every log line passes through the redactor (`stationToken`, raw proxy URL, proxy username/password, Basic auth value, URL userinfo, Bearer/Basic headers). Metadata keys matching token/secret/password/authorization/credential/cookie are dropped. Config validation errors never echo the proxy URL or token. The session descriptor contains no secrets. `check-config` prints the redacted summary.
- **No secrets in repo/tests**: tests use dummy strings (`test-station-token-not-a-real-credential`, `proxyuser`/`proxypass-super-secret`, `dummy-account-secret-not-real`) and loopback services only.
- **Local bind**: relay and CDP both bind `127.0.0.1`. The control plane URL is loopback by default; if remote, use an authenticated TLS tunnel (out of scope).
- **No real accounts**: this prototype never logs into Google/Microsoft/GitHub and never provisions account credentials.

---

## Tests

```powershell
cd "D:\save_files\aDrive\DeepSeek Harness\Muse-Creative-Campus\account-station\runner"
D:\app\nodejs\node.exe --test
```

Latest run: **75 tests, 75 pass, 0 fail** (~2–4 s). All tests use ephemeral loopback ports, temp dirs, mock upstream proxy, mock target/ip-check servers, mock control plane, mock CDP server, fake browser manager/spawn, and (for 5 tests) the **real** control plane from `../../src/app.js` with a temp SQLite data dir. No real network, no real Chrome, no real credentials, no processes left running.

| File | Tests | Coverage |
| --- | --- | --- |
| `config.test.js` | 9 | defaults, JSON/env/CLI precedence, token file, required/field validation, proxy protocol rejection (HTTPS/SOCKS "not supported yet"), numeric bounds, `extraBrowserArgs` pinning protection, redaction, CLI `check-config` output sanitization |
| `relay.test.js` | 10 | HTTP GET/POST via upstream, `Proxy-Authorization` injection and browser-header replacement, CONNECT tunnel through upstream, auth rejection, upstream down/502/close (never direct; target connection counters stay 0), 500 transparency, origin-form rejection, close teardown, logs credential-free |
| `ip-check.test.js` | 8 | match/mismatch via relay, plain-text IP, upstream failure (no direct contact), non-200/unparseable responses, timeout, HTTPS CONNECT routing, response parser |
| `control-client.test.js` | 5 | exact heartbeat payload/header shape, session GET/auth, 409 parsing, network/timeout errors sanitized |
| `browser.test.js` | 13 | pinned/leak flags, launch + CDP readiness + lock, single browser/profile lock, stale lock cleanup, occupied debug port, missing executable, early exit, CDP timeout, unexpected exit, stop timeout, wipe vs retain, descriptor atomic write/remove |
| `runner.test.js` | 18 | heartbeat payload/state, mismatch halt (no heartbeat at all), upstream failure retry/recovery/degrade, 409 ip_mismatch/blocked/disabled, 401, lease→browser→release lifecycle, wipe on lease end, local lease expiry on poll failure, already-expired lease, blocked/disabled via session, launch failure retry, always mode, unexpected browser exit relaunch, timer loops + clean stop, immediate session sync after a heartbeat reports assigned leases, stop during lease |
| `cli.test.js` | 7 | help/version, `verify-ip` exit 0/3/1, `start` exit 3 on mismatch and exit 5 on blocked (no Chrome launched, no heartbeat on mismatch, logs sanitized), sanitized config errors |
| `control-plane.integration.test.js` | 5 | full lifecycle against real control plane (heartbeat→lease→browser→release, audit, session, no secrets), mismatch leaves station `unconfigured` and queues member (202), upstream failure→recovery, admin disable observed via session (exit 6), timer heartbeats stay fresh |

Manual checks:

```powershell
D:\app\nodejs\node.exe .\src\cli.js help
D:\app\nodejs\node.exe .\src\cli.js check-config --config .\config.json
D:\app\nodejs\node.exe .\src\cli.js verify-ip --config .\config.json
```

---

## Configuring a real station with a user-provided static proxy

No credentials belong in this repo. On the station host:

1. **Create the station in the control plane** (admin token stays on the admin side):
   `POST /api/admin/stations` with `{label, service:"google", accountLabel, expectedIp:"<static exit IPv4>", accountSecret:"<shared account credential — local/secret store>", proxyUrl:"http://user:pass@host:port"}`.
   Save the returned `stationToken` once into a local file (e.g. `C:\ProgramData\MuseAccountStation\station.token`) with restrictive ACLs, or pass it via `MCC_STATION_TOKEN` from a secret store.
2. **Copy `config.example.json` to `config.json`** (ignored) and set:
   - `stationId` — the `stn_…` id returned by the control plane.
   - `stationTokenFile` (or env `MCC_STATION_TOKEN`) — never commit it.
   - `controlPlaneUrl` — `http://127.0.0.1:47820` if local, or the authenticated tunnel URL.
   - `browserPath` — e.g. `C:\Program Files\Google\Chrome\Application\chrome.exe` or `…\Microsoft\Edge\Application\msedge.exe`.
   - `profileDir` — a dedicated directory outside the repo, e.g. `C:\ProgramData\MuseAccountStation\runner\<stationId>\profile`.
   - `localRelayPort` — e.g. `47830` (loopback only).
   - `upstreamProxyUrl` — the static residential/landing proxy: `http://USER:PASSWORD@HOST:PORT`. Only HTTP proxies are supported today.
   - `expectedIp` — the exact static exit IPv4 the provider assigned to this proxy; must match the control plane's `expectedIp`.
   - `ipCheckUrl` — leave default or set a service reachable through the proxy; JSON `{ip}`/`{origin}` or plain text.
   - `heartbeatIntervalMs` — 30000 is fine (max 240000).
   - `remoteDebuggingPort` — e.g. 9222 (unique per station on the host).
3. **Validate**: `node src/cli.js check-config --config config.json` → confirm redacted summary.
4. **Check egress**: `node src/cli.js verify-ip --config config.json` → must print `outcome:"match"` and exit 0. If mismatch (exit 3), do not start/heartbeat: the proxy's exit IP differs from `expectedIp`.
5. **Start** the runner. Watch logs for `relay.listening`, `heartbeat.ok`, `browser.started`/`browser.closed`. The control plane station becomes `active`/assignable after the first verified heartbeat.
6. **First login**: a human uses the leased browser (via CDP/session descriptor) to sign into the shared Google account once; with `onReleaseProfile:"retain"` the profile keeps the login. No credentials are stored or typed by the runner.
7. **Firewall hardening (recommended)**: allow the station host to reach only the upstream proxy `host:port`, the control plane, and the IP-check endpoint; block other egress incl. IPv6 so OS/background traffic cannot leak.
8. **Admin reset after halt**: if the runner exits 3/4/5/6, the station needs an admin reset (`PATCH {status:"unconfigured"}` or a new `expectedIp`) and a runner restart after the proxy/config is fixed.

Each of the four Google shared accounts gets its own station, its own static proxy/exit IP, its own profile directory, and its own runner process; never reuse a profile or proxy between stations.

---

## Limitations / not yet implemented

- **No login/2FA/CAPTCHA automation** and no credential provisioning; the runner only manages the browser process/profile and never stores account passwords.
- **Upstream proxy protocols**: only static `http://` proxies with optional Basic auth. `https://` proxies and SOCKS4/5 are rejected with explicit "not supported yet" errors. No proxy rotation, no fallback proxy, no direct fallback (by design).
- **No remote tunnel / authenticated local endpoint**: CDP is loopback-only and unauthenticated; the desktop app must run on the station host (or use its own SSH/tunnel to the loopback port). The `leaseToken` handshake from the control plane is not consumed.
- **No tab/site-data reset between borrowers** in `always` mode; `wipe` deletes the whole profile (losing login). A future per-lease cleanup could clear non-auth site data.
- **Plain `ws://` Upgrade** is rejected by the relay (501); `wss://` works through CONNECT.
- **No OS firewall management**, no Windows service/Task Scheduler wrapper, no multi-station supervisor (one runner process per station). No log rotation.
- **IP check depends on `ipCheckUrl`**; a compromised/misconfigured endpoint returning the expected IP would fool the runner (the control plane trusts the runner's report). Use a reputable endpoint and keep `ipCheckUrl` in trusted config.
- **Lease-token handshake / member-to-station authorization** is not implemented on the local CDP handoff; any local process can connect to the CDP port while the browser is running.
- **Real Chrome smoke**: not run in the automated tests. To try it manually, use a real config with a real static proxy and run `verify-ip` then `start`; tests already assert the exact flag list and lifecycle with a fake spawn + mock CDP.
- **Control plane HTTP is plain** (loopback); remote control plane requires an external TLS tunnel.
