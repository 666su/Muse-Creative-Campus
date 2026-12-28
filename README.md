<p align="center">
  <a href="./README.md"><img src="https://img.shields.io/badge/English-0052CC?style=for-the-badge" alt="English"></a>
  <a href="./README.zh-CN.md"><img src="https://img.shields.io/badge/%E4%B8%AD%E6%96%87-495057?style=for-the-badge" alt="中文"></a>
</p>

# 🏢 Muse Creative Campus — one campus for every Muse account

A **local-first desktop workspace** for running many Muse accounts side by side: a 3D creative campus you can walk
through, a per-account browser environment (fixed proxy node, timezone, locale, stable screen/CPU/memory), a shared
account station with fixed-egress-IP rules, and an organization layer for teams, offices and meetings.

Built for the **GeeksforGeeks × OpenAI "Build with Codex"** competition. All demo data is clearly labeled
synthetic — no real accounts, passwords, cookies or tokens live in this repository.

![English 3D campus overview with synthetic demo data](docs/evidence/english-demo-2026-12-28/overview-all-desktop-en-1280x800.png)

*English 3D campus overview — 100 synthetic demo members, labeled `Demo data (synthetic)`.*

**English demo entry:** [http://127.0.0.1:47962/campus-overview.html?lang=en](http://127.0.0.1:47962/campus-overview.html?lang=en)
(the same entry supports `zone`, `member` and `panel` deep links; `lang=en` is preserved while navigating).

| Component | Value |
| --- | --- |
| Desktop shell | Electron 45 · Chromium 156 · Node.js 24+ (main entry: `desktop/`) |
| 3D frontend | Vanilla JS + offline Three.js (no build step, `campus/frontend/`) |
| Backend / host | Zero-dependency Node 24, built-in `node:sqlite` (`campus/backend/`, `campus/host/`) |
| Per-account browser | Isolated Chromium session partition `persist:muse-<uuid>` per Muse account |
| Network per account | Default / direct / fixed node — HTTP, HTTPS, SOCKS5 (+ optional Basic auth), never silently falls back |
| Shared account station | 1 account ↔ 1 machine ↔ 1 fixed egress IP; FIFO queue, leases, AES-256-GCM vault |
| Platform | Windows 10/11 (desktop); web preview runs anywhere Node 24 runs |

> 👤 **Author: Jason** ｜ 📝 Blog: https://blog.20240606.xyz/ ｜ 🐙 GitHub: https://github.com/666su

---

## Why

Running several Muse accounts from one PC usually means juggling browser profiles, proxies and logins — and losing
track of which account is where. Muse Creative Campus puts all of it in one place:

- **One desktop app** opens straight into a 3D campus; every Muse account gets an isolated browser session.
- **One fixed node per account** keeps account ↔ machine ↔ egress IP aligned, with credentials kept out of logs.
- **One organization view** maps accounts into companies, departments, offices and meeting rooms — so 100 members
  can be browsed as a real floor plan instead of a spreadsheet.

---

## Features

### 1. 3D Creative Campus (`campus/frontend/`)

- **5-floor campus** derived from the live organization directory: 1F public floor (talent market, shared meeting
  rooms, shared account station) → brand company floors (TechCircuit, TechCypress, TechBalsam in the demo) → group
  direct floor.
- **Hover-only name tags** for members and workstations; click a member to open the action panel
  (details / chat / dispatch job / enter 3D studio).
- **Per-member 3D studio** at `/office3d.html?officeKey=…`; organization page at `/org-preview.html`; two shared
  3D meeting rooms at `/campus-meeting-room.html?room=shared-a|shared-b`.
- **Read-only shared account station page** at `/campus-account-station.html`: shows machine, queue and availability
  status, never credentials.
- **Sample studio** at `/`: a cozy miniature apartment with an original mini Muse character — day/night cycle,
  simulated weather and states (explicitly marked simulated), interactive furniture, chat entry.
- Ready when WebGL is unavailable: floor navigation and member lists still work with a clear fallback notice.

### 2. Electron Desktop App (`desktop/`)

- **Main window is the 3D campus.** The main process starts the campus backend and same-origin host in-process,
  seeds 100 synthetic demo members on first run, and verifies the operator locally as owner — no token pasting.
- **Account manager (Ctrl+2):** reorder the account list with ↑ up / ↓ down buttons (order persisted); add a Muse account → generates an account UUID, creates an isolated Chromium session
  partition `persist:muse-<uuid>`, and opens the muse.ai login window; also open cloud chat, rename, or delete
  (which clears the partition data and encrypted proxy credentials). The account UUID is used to bind a talent-pool
  member to a real account.
- **Cloud chat bridge:** clicking a member's "Chat" entry in the campus opens/focuses that account's muse.ai window;
  if the account is not registered on this machine, the UI says so instead of guessing.
- **Settings (Ctrl+,):** app version, Electron / Chromium / Node versions, account count, campus URL (copy / open in
  browser), data directory (open folder), and an opt-in **Muse page auto-approve** switch.
- **Muse page auto-approve (opt-in, off by default):** when enabled, each Muse account window (and its popups) watches
  the page and clicks visible `Allow once` / `Allow` / `Always allow` / `允许` / `始终允许` / `批准` / `同意` buttons
  automatically (deny/cancel buttons are never matched). The toggle applies to open windows immediately and persists in
  `desktop-settings.json`. It also auto-approves data-sharing / file-upload prompts, so enable it only for trusted
  tasks. Muse's own dropdown option "Always allow for this scheduled task" remains available for per-task scoping.
- **Pending choice & approval prompts (待处理选择与授权):** each Muse window reports visible approval prompts and
  ask-user multiple-choice option chips to the desktop main process. The 3D overview shows a top amber banner and a
  `待处理 N` header badge naming the accounts waiting on you; `/campus-prompts.html` lists every pending choice /
  approval per account with clickable option buttons and an "open this employee's window" button. Clicking an option
  sends your choice back to that Muse page by clicking the matching button.
- **Legacy Tauri shell** under `app/` is kept for historical reference only; `desktop/` is the current main entry.

### 3. Per-Account Node & Browser Environment (`desktop/account-environment.mjs`)

- **Network mode** per account: Default / Direct / Fixed node.
  - Fixed nodes support **automatic protocol selection** plus explicit HTTP, HTTPS and SOCKS5, with optional Basic
    authentication. With `auto`, the app probes the node's HTTP / HTTPS / SOCKS5 tunnel latency with that account's
    credentials when testing or opening the account window and uses the fastest working protocol (cached 10 minutes per
    node + credentials). Schemeless pasted addresses default to `auto`; explicit URL schemes are kept.
  - The connection test timeout is 20 s so slow residential gateway nodes are not misreported as unreachable.
  - Auto mode only considers protocols Electron/Chromium can actually use: HTTP, HTTPS proxies and no-auth SOCKS5.
    Credentialed SOCKS5 is rejected because Chromium does not pass SOCKS5 usernames/passwords (`app.on('login')` is
    never fired for it). Transient probe drops are retried once, and HTTP is used as a safe fallback if probing fails.
  - Chromium `fixed_servers` routing; a broken fixed node **never falls back to direct**.
  - Proxy credentials are encrypted via Electron `safeStorage` in `account-proxy-secrets.json`; accounts.json, IPC,
    UI and logs never contain or echo plaintext credentials.
  - Unsupported protocols (VMess / VLESS / SS / Trojan / Hysteria2 / TUIC / AnyTLS, subscriptions, proxy pools)
    are rejected with an actionable message.
- **Paste node address:** parses full `http(s)://` / `socks5://` URLs, plus agent-style schemeless forms
  `host:port:username:password` and `username:password@host:port`. Schemeless input never guesses the protocol —
  you pick it explicitly before testing/saving.
- **Draft "Test connection"** uses an isolated in-memory session, reports actual exit IP and latency, blocks
  redirects, never writes account files, and only reuses saved credentials for the exact same node.
- **Browser environment:** IANA timezone presets, locale auto (legacy mapping) or explicit, Electron token stripped
  from UA plus a per-session request-header guard, stable screen / CPU / memory values derived deterministically
  from the Muse UUID (FNV-1a). Changes apply on the next open of that account.
- **Sample studio and UI** are the only local simulations; real Muse login and real muse.ai are not performed by
  the test suites.

### 4. Shared Account Station (`account-station/`)

- Control plane prototype: **1 account ↔ 1 machine ↔ 1 fixed static egress IP**; FIFO queue, idempotent requests,
  leases / renew / release / timeout reclaim, station-level and member-level mutual exclusion, audit log, fixed-IP
  verification (mismatch blocks, never auto-swaps IP), AES-256-GCM credential vault.
- Runner prototype: local relay with fixed upstream egress (HTTP + CONNECT, no direct fallback), egress IP check via
  the relay, heartbeat only when verification matches, isolated Chrome profile/CDP.
- **Not included yet:** login / 2FA / captcha automation, real Google / Microsoft / GitHub machine credentials.
  The runner never stores account passwords.

### 5. Campus Backend & Organization (`campus/backend/`, `src/`)

- SQLite-persisted roster and status (`source` distinguishes real vs simulated), organization (companies,
  departments, manager rooms, direct departments, talent pool), offices, cross-org meetings, member actions,
  content hall (posts / comments / likes / moderation / audit) and a cloud-chat request queue.
- Admin token + per-Muse Worker tokens; tokens are stored hashed; writes require the right role.
- Public reads return only the minimal organization projection — no account UUIDs, private chats, task bodies or
  owner tokens.

---

## Screenshots

| Overview | Brand floor |
| --- | --- |
| ![English overview](docs/evidence/english-demo-2026-12-28/overview-all-desktop-en-1280x800.png) | ![English TechCircuit floor](docs/evidence/english-demo-2026-12-28/techcircuit-desktop-default-en-1280x800.png) |

![English member operations panel](docs/evidence/english-demo-2026-12-28/techcircuit-desktop-selected-en-1280x800.png)

*Selecting a member opens the English operations panel and the English workstation cloud bubble.*

*All screenshots were captured from the running browser at the `?lang=en` entry with synthetic demo data (100 demo members, labeled `Demo data (synthetic)`). The Chinese README keeps the existing Chinese screenshots.*

---

## Quick Start

### Desktop app (Windows, from source)

Requirements: **Node.js 24+**, Windows 10/11, run from a local disk (Electron can crash when launched directly
from cloud-synced virtual drives).

```powershell
npm install
npm run desktop          # Electron main window = 3D campus (Ctrl+2 account manager, Ctrl+, settings)
npm run build:desktop    # electron-builder → dist-desktop/ (portable + NSIS installer)
npm run test:desktop     # desktop unit tests
```

> If your shell sets `ELECTRON_RUN_AS_NODE=1` (some agent shells do), unset it before `npm run desktop`.

On first run the app creates `%APPDATA%\muse-creative-campus\` (`accounts.json`, `campus-admin-token.txt`,
`campus-data/`). Use `MUSE_CAMPUS_DESKTOP_USERDATA` to point at an isolated data directory. The old 叠号/MCC data
directories are never read or written.

### Web campus (browser preview)

Default ports: host **47962**, campus backend **47961**, account station **47820**.

```powershell
$env:CAMPUS_DATA_ROOT = "$PWD\.campus-runtime\demo"
$env:CAMPUS_ORG_SOURCE = "demo"
node scripts/seed-campus-org-demo.mjs --db "$env:CAMPUS_DATA_ROOT\campus\office.sqlite3" --total 100
npm run campus:start
```

Open `http://127.0.0.1:47962/campus-overview.html` for the Chinese 3D overview (default) or
`http://127.0.0.1:47962/campus-overview.html?lang=en` for the English demo entry; `/org-preview.html` is the
organization page, `/campus-meeting-room.html?room=shared-a` is a meeting room, and `/` is the sample studio.
Tokens needed for write operations are written to `tokens.json` inside that data directory — keep them local.

To seed an isolated English synthetic demo database for screenshots or local evaluation:

```powershell
node scripts/seed-campus-org-demo.mjs --db "$env:CAMPUS_DATA_ROOT\campus\office.sqlite3" --total 100 --locale en --brands "TechCircuit,TechCypress,TechBalsam"
```

Standalone sample studio (no backend): `node campus/frontend/serve.mjs` → `http://127.0.0.1:47960/`.

---

## Project Structure

```text
desktop/                    Electron desktop app (main entry)
  main.mjs                  main process: campus backend + host, windows, IPC
  accounts.html / .js       account manager + per-account node/browser environment UI
  account-environment.mjs   proxy parsing, timezone/locale/UA/screen derivation
  proxy-secret-store.mjs    safeStorage-encrypted proxy credentials
  proxy-test.mjs            draft connection test (exit IP + latency)
  preload-*.cjs             contextBridge preloads
  tests/                    unit tests + isolated Electron E2E scripts
  preview/                  isolated local preview launcher (synthetic mock target/proxy)
campus/
  frontend/                 3D campus frontend (vanilla JS + offline Three.js)
  backend/                  roster / org / offices / meetings / content hall / chat queue
  host/                     same-origin host: static frontend + API proxy
account-station/            shared account station control plane + runner prototype
src/                        legacy local control plane / organization core
public/                     offline Three.js, avatars (Rocketbox), furniture (Kenney)
scripts/                    start-campus.mjs, seed demo data, workers
app/                        legacy Tauri 2 shell (historical reference; derived from 叠号)
docs/                       architecture, handoffs, Codex evidence, screenshots
tests/                      root unit/integration tests
```

---

## Tests

Run the suite relevant to your change; details and latest recorded results are in
[`docs/codex-evidence.md`](docs/codex-evidence.md).

```bash
# Desktop unit tests
npm run test:desktop

# 3D frontend tests (run each directly; no test runner needed)
node campus/frontend/test/campus-floors.test.mjs
node campus/frontend/test/campus-account-station.test.mjs
node campus/frontend/test/campus-overview.test.mjs
node campus/frontend/test/campus-overview-boot.test.mjs
node campus/frontend/test/office-entry.test.mjs
node campus/frontend/test/office-entry-boot.test.mjs
node campus/frontend/test/muse-model.test.mjs

# Campus backend (5 files)
node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none \
  campus/backend/test/campus.test.js campus/backend/test/office-org.test.js \
  campus/backend/test/office-meetings.test.js campus/backend/test/office-member-actions.test.js \
  campus/backend/test/office-cloud-chat.test.js

# Root control plane / org / meetings / seed
node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none \
  tests/office-scheduler.test.js tests/office-organization.test.js tests/office-directory.test.js \
  tests/office-cross-org-meeting.test.js tests/start-campus-env.test.js tests/seed-campus-demo.test.js
```

Isolated Electron end-to-end scripts (real Electron 45 / Chromium 156, temporary app copy, isolated `userData`,
local mock target/proxy — no real accounts or real muse.ai):

```bash
node desktop/tests/account-environment-e2e.mjs
node desktop/tests/proxy-paste-e2e.mjs
```

---

## Demo vs. Real Data

- **Synthetic demo:** 100 demo Muse members, demo brands, demo meeting rooms, the local preview cloud/proxy. Always
  labeled `Demo data (synthetic)` in the English entry and `演示数据（合成）` in the Chinese entry.
- **Real:** your local Muse account records (UUID, alias, per-account node/browser settings) live only in your local
  app data directory and are never committed. Real Muse login/cookies stay in each account's Chromium partition on
  your machine.
- **Boundaries:** real Muse login flows, real shared account-station machines, HTTPS proxy E2E against real
  endpoints, and installer signing are not verified by the automated tests. See the evidence log for exact scope.

---

## Security

- Never commit account passwords, cookies, tokens, vault keys or real user data. `.campus-runtime/` and local data
  directories are gitignored.
- Proxy credentials are encrypted with Electron `safeStorage`; the UI, IPC and logs expose only non-secret metadata.
- The fixed-node path never falls back to a direct connection; failed connections surface actionable errors.
- Tokens for the local campus API are stored hashed; public campus endpoints expose only the minimal organization
  projection.
- No telemetry, no background uploads. Network access is limited to the endpoints you configure (muse.ai for cloud
  windows, your proxy nodes, and the explicit connection-test probe).

---

## Competition & Codex Evidence

This repository is an entry for the **GeeksforGeeks × OpenAI "Build with Codex"** competition. The full evidence
pack — what was built with Codex, what was implemented and self-tested by DSH, and independent Codex verification —
is recorded in:

- [`docs/Build-with-Codex-参赛证据包.md`](docs/Build-with-Codex-参赛证据包.md) — eight-stage evidence package
- [`docs/codex-evidence.md`](docs/codex-evidence.md) — dated work log with files, commands and results
- [`AGENTS.md`](AGENTS.md) — repository rules and working agreements

Only real work is recorded there; unverified items are marked as such.

---

## Attribution & License

- **Project license:** [MIT](./LICENSE).
- **Upstream account-center heritage:** the legacy shell under `app/` and the account-center concept are derived
  from [叠号 / Multi-Agent Account Manager](https://github.com/ldjx7/multi-agent-account-manager) by ldxj7
  (Apache License 2.0, base commit `d3a228e`, v0.9.0). The Electron account center ports its time-zone override
  and adapts its language and browser-environment presets. Muse Creative Campus adds the Electron integration,
  3D campus, organization and meeting workflows, task coordination, campus backend/host, and shared account
  station. See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
- **3D assets:** Three.js r188 (MIT), rocketbox-threejs (MIT, Microsoft Rocketbox avatars, MIT), Kenney Furniture
  Kit 2.0 (CC0) — licenses and attribution files live beside the assets under `public/`.
- Not affiliated with Muse or any of the services mentioned.
