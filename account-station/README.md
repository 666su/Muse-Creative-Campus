# Muse Account Station

Prototype **control plane + FIFO lending queue + encrypted config vault** for Muse shared account stations.

One station = one account ↔ one isolated browser profile/station ↔ one fixed static egress IP. Muse agents (members) ask for a service (`google`, `microsoft`, `github`, …); the control plane either grants a free, freshly IP-verified station or puts the agent in a per-service FIFO queue. Each station and each member can hold at most one active lease.

- Runtime: **Node.js 24** (tested with `v24.15.0`), native ESM.
- Storage: built-in **`node:sqlite` (`DatabaseSync`)**, single SQLite file.
- Dependencies: **zero** (no npm packages, no dev dependencies).
- Platform target: Windows; binds **`127.0.0.1:47820`** by default.

> **Not included yet: the browser station runner.** This repository is only the control plane. The future runner (fixed-proxy Chromium, isolated browser profile per station, login/2FA, remote browser access, local credential access) must heartbeat this service with the egress IP it actually observes through the fixed proxy. See [Station runner contract (phase 2)](#station-runner-contract-phase-2).

---

## Quick start

```powershell
cd "D:\save_files\aDrive\DeepSeek Harness\Muse-Creative-Campus\account-station"

# Generate a long random admin token (keep it out of source control and shell history):
D:\app\nodejs\node.exe -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

$env:MAS_ADMIN_TOKEN = "<paste the generated token>"
D:\app\nodejs\node.exe .\src\server.js
# [muse-station] listening on http://127.0.0.1:47820
```

The server **refuses to start** if `MAS_ADMIN_TOKEN` is missing, empty or whitespace-only. There is no insecure test switch and no built-in way to fake a station: tests issue real station tokens and call the real heartbeat endpoint.

Runtime data defaults **outside the repository**:

- Windows: `%LOCALAPPDATA%\Muse-Creative-Campus\account-station`
- Fallback: `~/.muse-account-station`
- Override: `MAS_DATA_DIR=D:\path\to\private\data`

`data/`, SQLite files, `vault.key`, and `.env*` are ignored by `.gitignore`. Never commit runtime data or keys.

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `MAS_ADMIN_TOKEN` | *(required)* | Admin bearer token. Server exits if absent/blank. |
| `PORT` | `47820` | Listen port on `127.0.0.1`. |
| `MAS_DATA_DIR` | `%LOCALAPPDATA%\Muse-Creative-Campus\account-station` | Private data dir containing `station.sqlite3*` and `vault.key`. |
| `MAS_SWEEP_INTERVAL_MS` | `15000` | Background sweep interval. `0` disables the timer (sweeps still run on every request). |
| `MAS_LEASE_TTL_MS` | `600000` (10 min) | Initial lease TTL; also the renewal step. |
| `MAS_LEASE_MAX_TTL_MS` | `3600000` (60 min) | Hard cap measured from `createdAt`. |
| `MAS_IP_FRESH_MS` | `300000` (5 min) | Maximum age of a matching heartbeat verification for assignment. |
| `MAS_LOG_REQUESTS` | unset | Set to `1` for minimal request logs (method, masked path, status only). |

Do not weaken the TTL/freshness env values in production; defaults encode the required security policy. They exist so staging/tests can tune timing.

### Run tests

```powershell
cd "D:\save_files\aDrive\DeepSeek Harness\Muse-Creative-Campus\account-station"
D:\app\nodejs\node.exe --test
```

Tests use temporary data directories, a fake clock, dummy credentials/documentation IP ranges (`203.0.113.0/24`, `198.51.100.0/24`), and only loopback HTTP. No external network or real credentials are used. Latest run: **10 tests, 10 pass, 0 fail**.

Syntax check:

```powershell
Get-ChildItem .\src\*.js, .\test\*.js | ForEach-Object { & D:\app\nodejs\node.exe --check $_.FullName }
```

---

## Files

```
Muse-Creative-Campus/account-station/
├── package.json          ESM, zero dependencies, start/test scripts
├── .gitignore            ignores data dirs, SQLite files, keys, .env*
├── README.md
├── src/
│   ├── app.js            createServer/createApp, HTTP routing, auth, body limits
│   ├── server.js         CLI entry point, env validation, graceful shutdown
│   ├── engine.js         queue/lease/station/member logic, IP guard, sweep, audit
│   ├── store.js          node:sqlite schema, parameterized queries, unique indexes
│   ├── vault.js          AES-256-GCM vault + key file creation/permissions
│   ├── security.js       token generation/hashing, IPv4/service validation, audit redaction
│   ├── validation.js     request-body field validation
│   ├── config.js         env/default configuration
│   └── errors.js         HttpError helpers
└── test/
    └── station.test.js   node --test suite (10 tests)
```

`createServer(options)` is exported from `src/app.js`; it returns an `http.Server` that is not yet listening, with `server.app = { engine, store, vault, handler, config, close }`. Tests use `server.listen(0, '127.0.0.1')`. Closing the HTTP server clears the sweep timer and closes SQLite.

---

## Data model

| Table | Key fields | Notes |
| --- | --- | --- |
| `members` | `id`, `name`, `token_hash`, `enabled`, `created_at` | Member token returned only at creation; only SHA-256 stored. |
| `stations` | `id`, `label`, `service`, `account_label`, `expected_ip`, `status`, `token_hash`, encrypted config (`config_enc`/`config_iv`/`config_tag`), `observed_ip`, `ip_verified_at`, `last_heartbeat_at`, `agent_version`, timestamps | `status ∈ unconfigured, active, disabled, blocked`. Config JSON holds `accountSecret` and `proxyUrl`, encrypted at rest. |
| `tickets` | `seq` (FIFO order), `id`, `member_id`, `service`, `purpose`, `idempotency_key`, `state`, `enqueued_at` | `state ∈ waiting, assigned, expired, cancelled`; unique `(member_id, idempotency_key)` and partial unique "one waiting ticket per member per service". |
| `leases` | `id`, `ticket_id`, `station_id`, `member_id`, `state`, `purpose`, `token_hash`, token ciphertext (until first delivery), `token_delivered`, `created_at`, `expires_at`, `last_renewed_at`, `ended_at`, `end_reason` | `state ∈ active, released, expired, revoked`; partial unique indexes enforce one active lease per station and per member. |
| `audit_log` | `id`, `at`, `actor_type`, `actor_id`, `action`, `target_type`, `target_id`, `result`, `details` (sanitized JSON) | Never contains secret/proxy/token values. |

IDs are prefixed UUIDs (`mem_…`, `stn_…`, `tkt_…`, `lse_…`). All API timestamps are ISO-8601 UTC strings over epoch-millisecond DB columns.

---

## API summary

All request and response bodies are JSON. Authenticated routes use `Authorization: Bearer <token>`; the route family determines which token is accepted. Errors look like `{"error":"code","message":"…"}` (some include extra fields such as `state` or `leaseId`).

### Admin — Bearer `MAS_ADMIN_TOKEN`

| Method & path | Body / query | Response |
| --- | --- | --- |
| `POST /api/admin/members` | `{name}` | `201 {member, token}` — member token is shown **once**. |
| `GET /api/admin/members` | — | `200 {members}` |
| `PATCH /api/admin/members/:id` | `{name?, enabled?}` | `200 {member}`. Disabling cancels waiting tickets, revokes an active lease and promotes the next waiter. |
| `DELETE /api/admin/members/:id` | — | `200 {member, disabled:true}` — soft disable (idempotent), same side effects as `enabled:false`. |
| `POST /api/admin/stations` | `{label, service, accountLabel?, expectedIp, accountSecret?, proxyUrl?}` | `201 {station, stationToken}` — station token is shown **once**; station starts `unconfigured`. Secrets are stored encrypted and never returned. |
| `GET /api/admin/stations` | — | `200 {stations}` — masked: `configStatus {accountSecretSet, proxyUrlSet, readable}` only, no token hashes/ciphertext/secret values. |
| `PATCH /api/admin/stations/:id` | any of `{label, accountLabel, expectedIp, accountSecret, proxyUrl, status, enabled}` | `200 {station}`. `status` may be `disabled` or `unconfigured`; `enabled` is a convenience alias (`false→disabled`; `true` keeps an already-active station active and enables any other station as `unconfigured`). `active` is set **only** by a verified heartbeat. Changing `expectedIp` or explicitly resetting to `unconfigured` clears verification and revokes any active lease. Updating config re-encrypts the JSON. |
| `POST /api/admin/stations/:id/rotate-token` | — | `200 {station, stationToken}` — old station token stops working immediately. |
| `GET /api/admin/queue` | — | `200 {generatedAt, queue:[{ticketId, service, position, memberId, memberName, purpose, enqueuedAt}]}` — waiting tickets only, FIFO position per service. |
| `GET /api/admin/leases` | `?state=active\|released\|expired\|revoked\|all` (default all) | `200 {generatedAt, leases:[…]}` with `memberName`, `stationLabel`, `service`. No token hashes/ciphertext. |
| `POST /api/admin/leases/:id/force-release` | — | `200 {released:true, lease, assignedLeases}` — state becomes `revoked`, reason `admin_force_release`; next waiter is promoted. `409` if not active. |
| `GET /api/admin/audit` | `?limit=1..500` (default 100) | `200 {entries:[{id, at, actor:{type,id}, action, target:{type,id}, result, details}]}` newest first. |

**Admin station reset/unblock:** `PATCH {status:"unconfigured"}` (or supplying a new `expectedIp`) removes `blocked`/`disabled`, clears `observedIp`, `ipVerifiedAt`, `lastHeartbeatAt`, revokes any active lease, and requires a fresh matching heartbeat before the station is assignable again.

### Member — Bearer member token

| Method & path | Body / headers | Response |
| --- | --- | --- |
| `POST /api/leases` | `Idempotency-Key` header required; `{service, purpose}` | `201 {ticketId, lease, leaseToken, station:{id,label,service}}` when a verified free station exists; else `202 {ticketId, state:"waiting", service, purpose, position, enqueuedAt}`. Idempotent replay returns the same ticket (`200` if already assigned/ended, `202` if waiting) and never creates a second entry. A different key for the same waiting service returns the existing waiting ticket (`reused:true`). `409 member_has_active_lease` if the member already has an active lease. |
| `GET /api/leases/me` | — | `200 {lease\|null, waitingTickets:[…], serverTime}`. Active lease includes nested `station`; no tokens are delivered here. |
| `GET /api/leases/ticket/:ticketId` | — | `200` with `{ticketId, state, service, purpose, position, enqueuedAt, ...}`. Waiting → `position`. Assigned → `position:null`, `lease`, `station`, and **`leaseToken` only on first delivery**. Ended → `state:"expired"` or `"cancelled"` plus latest `lease` info; no token. Owner only (`403` for other members). |
| `POST /api/leases/:id/renew` | — | `200 {lease, extended, atMaxTtl}`. Adds 10 min to current `expiresAt`, capped at `createdAt + 60 min`. `409` if no longer active. |
| `POST /api/leases/:id/release` | — | `200 {released:true, lease, assignedLeases}`; idempotent if already released (`alreadyReleased:true`). `409` if expired/revoked. Immediately promotes the next waiter for the service. |

### Station (runner) — Bearer station token; the token must belong to `:id`

| Method & path | Body | Response |
| --- | --- | --- |
| `POST /api/stations/:id/heartbeat` | `{observedIp, agentVersion?}` | Match: `200 {verified:true, station, assignedLeases}` and updates `observedIp`, `ipVerifiedAt`, `lastHeartbeatAt`, status `active`. Mismatch: `409 {error:"ip_mismatch", message, station, revokedLeaseId, assignedLeases}`; station becomes `blocked`, active lease is revoked, waiting tickets stay waiting, audit alert `station.ip_mismatch`. A `blocked`/`disabled` station gets `409 station_blocked`/`station_disabled` and cannot self-recover. |
| `GET /api/stations/:id/session` | — | `200 {state:"free"\|"in_use", station:{id,label,service,status,assignable}, lease:null\|{id,memberId,memberName,purpose,createdAt,expiresAt,lastRenewedAt}, serverTime}`. **Never returns `accountSecret`, `proxyUrl`, IPs, tokens or hashes.** |

`observedIp` must be a non-empty string of at most 64 characters. A syntactically invalid value is treated as a mismatch (fail closed), not ignored.

### Public — no auth

`GET /api/status` → `200 {generatedAt, services:{ <service>: {queueLength, stations:[{id,label,state}]} }}`

- Only `id`, `label`, `state` per station. No IPs, account labels, member data, tokens or secrets. Station labels are public: choose labels that do not contain emails or other sensitive data.
- `state` values:
  - `blocked` — station status `blocked` (IP mismatch).
  - `offline` — disabled, or `active` with stale/unverified IP heartbeat.
  - `waiting` — newly created/reset, never verified (status `unconfigured`).
  - `in_use` — fresh active station holding an active lease.
  - `queued` — fresh active station is free, but waiting tickets exist (for example every waiting member already holds another active lease).
  - `free` — fresh active station, free, no waiting tickets for the service.
- Services with a queue but no stations still appear with `stations: []`.
- `Access-Control-Allow-Origin: *` is set **only** on `/api/status` (and `OPTIONS /api/status`) for the dashboard. No other route has CORS headers.

---

## Queue and lease semantics

- **FIFO per service** by auto-increment ticket `seq`.
- **Queue positions** are 1-based and count waiting tickets for the same service up to and including this ticket.
- **One waiting ticket per member per service.** A member may wait for multiple different services, but the assignment loop skips a member who currently holds an active lease (their ticket stays waiting), so the member never gets two active leases and does not head-of-line block other members.
- **One active lease per member and per station** is enforced both by logic and by SQLite partial unique indexes.
- **Idempotency key** is unique per member (not per service). Reusing the same key always returns the original ticket, even if the body differs or the ticket has ended; use a new key for a new request. An ended ticket replayed with its old key returns `200` with that ticket's final state. Idempotency keys are stored to enforce dedupe; use opaque random values and never put credentials in them.
- **Direct grant** (`201`) creates the ticket as `assigned`, stores only the lease-token hash, and marks the token delivered. If the `201` never reaches the client, that token is not recoverable; the member can release/force-release and submit a new request under a new key.
- **Queued grant**: when a ticket is promoted, the lease token is encrypted with AES-256-GCM (AAD bound to the lease id) and stored as ciphertext for one-time delivery. Delivery happens atomically on the first poll of the assigned ticket (or an idempotent POST replay, if the client replays before polling): the token is decrypted, `token_delivered=1` is set, and ciphertext columns are cleared in the same transaction. Every later response omits `leaseToken`.
- **Ticket states:** `waiting → assigned`; when a lease ends (released, expired, revoked) its ticket becomes `expired`; waiting tickets cancelled because the member was disabled become `cancelled`.
- **Lease expiry:** sweep on every request plus the background interval. Expired → lease `expired`, ticket `expired`, station freed, next waiter promoted. An app-start sweep settles anything that expired while the process was down.
- **Renewal:** initial expiry `createdAt + 10 min`; each call adds 10 min to the current expiry; hard cap `createdAt + 60 min`. At the cap, renew returns `200` with `extended:false, atMaxTtl:true` and does not move `expiresAt`. Expired/revoked/released leases return `409`.
- **Release** frees the station and promotes the next waiter synchronously before the response returns. Force-release by admin does the same with lease state `revoked`.
- **Member disable** cancels that member's waiting tickets, revokes their active lease, and promotes the next waiter. Re-enabling does not restore an old lease; old idempotency keys still replay their ended tickets.
- The service accepts any valid service name matching `^[a-z0-9][a-z0-9_-]{0,31}$`; there is no hard-coded service allowlist.

## IP guard and station lifecycle

A station is assignable **only if all** of these hold:

1. `expectedIp` is set (validated public IPv4 on create/update).
2. DB status is `active`.
3. A heartbeat matching `expectedIp` was verified within the last 5 minutes.
4. Current `observedIp === expectedIp`.
5. It has no active lease.

`expectedIp` rejects loopback, RFC1918 private, CGNAT, link-local, multicast, reserved and unspecified ranges. Documentation ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`) are accepted so dummy data works offline.

- New station → `unconfigured`; only a matching heartbeat moves it to `active`.
- Heartbeat match while `unconfigured`/`active` → `active`, fresh verification, waiting tickets for its service are promoted immediately.
- Heartbeat mismatch → `blocked`, `ipVerifiedAt` cleared, active lease `revoked` (`end_reason=ip_mismatch`), waiters remain waiting, audit alert. No alternate/fallback IP is ever tried for that station.
- Blocked station must be reset by an admin (`status:"unconfigured"` or a new `expectedIp`) and then pass a fresh matching heartbeat. Heartbeats from blocked/disabled stations are rejected without state change.
- An `active` station whose verification goes stale is effectively offline for assignment; its public state becomes `offline` until it heartbeats again.
- Admin disabling a station or changing `expectedIp`/resetting it revokes any active lease. Waiting tickets for the service remain waiting and are promoted only if another eligible station is free.
- **Trust boundary:** the server does not probe proxies or observe egress itself. The station runner must measure the public egress IP of the fixed proxy it is actually using and report it in the heartbeat. The static-IP guarantee therefore depends on keeping station tokens secret and on the runner behaving correctly. Do not add "simulate heartbeat" or fallback-IP paths in production.

## Security model

- **Admin auth fails closed.** `MAS_ADMIN_TOKEN` is required; admin routes compare it in constant time to the bearer token. There is no default admin token and no unauthenticated admin route.
- **Role separation by route.** Admin, member, station and lease tokens are random 256-bit values with distinct prefixes and cannot be used interchangeably. Member tokens are looked up by SHA-256 hash; station tokens are also hash-looked-up and scoped to their station id. Disabled members are rejected with `403`.
- **Token storage.** Member, station and lease tokens are stored as SHA-256 hashes. Only the encrypted, undelivered lease token is temporarily recoverable (AES-256-GCM), and its ciphertext is wiped on first delivery or when the lease ends. Plaintext tokens are never written to SQLite.
- **Config vault.** Station `accountSecret` (string or JSON object) and `proxyUrl` are serialized as JSON and encrypted with **AES-256-GCM** (random 96-bit IV per encryption, 128-bit tag, AAD `station:<id>:config:v1`). `leaseToken` ciphertext uses AAD `lease:<id>:token:v1`.
- **Vault key.** `<dataDir>/vault.key` is 32 random bytes created atomically with `O_EXCL`, mode `0600` where supported, and a best-effort Windows ACL restriction (`icacls /inheritance:r /grant:r <user>:F`) is applied. Losing this key makes encrypted station configs and undelivered lease tokens unrecoverable; back up the data dir and key together, and never commit them.
- **No secret egress.** `accountSecret`, `proxyUrl` and decrypted config are never returned by any API or written to audit/log output. Admin station views expose only booleans (`configStatus`). The station session endpoint omits credentials entirely. Validation errors for proxy URLs do not echo the URL. `GET /api/status` exposes only station id, label and derived state.
- **Logs.** By default there are no request logs. With `MAS_LOG_REQUESTS=1`, only method, id-masked pathname (no query string), and status are logged. Request bodies, headers, tokens, parameters and secrets are never logged. Internal errors log only an error name/code.
- **Public surface.** `/api/status` is the only unauthenticated route. CORS is limited to it. The server binds loopback `127.0.0.1`; it does not provide TLS. If the dashboard/agents are remote, put it behind an authenticated TLS reverse proxy or tunnel.
- **Request handling.** JSON object bodies only, 64 KiB limit, strict field validation. SQL is parameterized; no dynamic values are interpolated into SQL except whitelisted column names in update helpers.
- **Credential provisioning is out of scope.** There is deliberately **no API that hands the account password or proxy credentials to a runner**. A future runner is expected to read a local credential source (station-local vault/config) or a separately designed, strongly authenticated delivery mechanism. Do not add an unauthenticated secret-download route.

## Audit log

Actions include `member.created/renamed/enabled/disabled`, `station.created/updated/token_rotated/heartbeat_verified/heartbeat_rejected/ip_mismatch`, `ticket.queued/cancelled`, `lease.assigned/renewed/released/expired/revoked/force_released`. Actor types are `admin`, `member`, `station` and `system`. Details hold ids, service names, reasons and timestamps, and pass through a redactor that drops/redacts secret-, token-, password-, proxy- and credential-like keys and truncates long strings. The admin audit endpoint is newest-first and limited; there is no automatic retention purge.

---

## Station runner contract (phase 2 — not included)

The following pieces are intentionally **not implemented here**:

- fixed-proxy Chromium/Playwright/Firefox launch, per-station isolated browser profile, profile locking
- Google/Microsoft/GitHub login, session refresh, 2FA/CAPTCHA handling
- remote browser/CDP access for Muse agents
- local credential storage on each station and provisioning of `accountSecret`/`proxyUrl`
- egress IP measurement, proxy health checks and automatic recovery tooling
- rendering the 3D dashboard that consumes `GET /api/status`

What the future runner must do against this control plane:

1. Start Chromium (or another browser) with the station's fixed static proxy and isolated profile; obtain the credentials from a **local** credential store, not from this API.
2. Measure the public egress IP actually observed through that proxy.
3. `POST /api/stations/:id/heartbeat` with `{observedIp, agentVersion}` using its station bearer token, frequently enough that verification never goes stale (well under 5 minutes; e.g. every 60–120 s). Keep the station token secret.
4. On `409 ip_mismatch` / `station_blocked` / `station_disabled`: fail closed, stop lending, surface an admin alert. Only an admin reset/`expectedIp` change plus a subsequent fresh matching heartbeat recovers the station.
5. Poll `GET /api/stations/:id/session` to learn whether the station is `free` or `in_use`. If `in_use`, the returned lease metadata says which member/purpose owns the browser and when the lease expires.
6. When the lease ends (member release, expiry, revoke), tear down/reset the browser profile as required and report the next heartbeat. Expiry/queue promotion is handled server-side; the runner does not assign stations.

**Lease token note:** the one-time `leaseToken` is issued to the member and its hash is retained, but this prototype defines no endpoint that accepts it yet. It is reserved for the phase-2 runner/browser handshake; current member APIs authenticate with the member token and the station session API authenticates with the station token. Do not treat `leaseToken` as a substitute for the station token.

## Known limitations / caveats

- Single Node process, single SQLite database. Transactions serialize safely in-process, and partial unique indexes backstop invariants, but there is no multi-instance/HA mode. Do not run two control-plane processes against the same data dir.
- The SQLite file is not full-database encrypted. Station account/proxy config and undelivered lease tokens are field-encrypted with AES-256-GCM; metadata such as names, labels, purposes, IP addresses, token hashes, idempotency keys and audit details is stored as plaintext. Protect the whole data directory with OS ACLs and (where appropriate) volume encryption.
- Display fields are not encrypted: member `name`, station `label` (public in `/api/status`), `accountLabel` (admin only), `purpose` (admin, owning member and the station runner while the lease is active) and service names. Never put credentials or other secrets in these fields.
- No TLS in this process; designed to bind loopback behind a reverse proxy/tunnel.
- One admin token, no admin identities/rotation API; rotate by restarting with a new `MAS_ADMIN_TOKEN`.
- No rate limiting on heartbeats or lease requests; loopback binding is the primary protection. Add a reverse-proxy rate limit if exposed.
- The server trusts the station-reported `observedIp`; real egress verification/proxy probing must be implemented by the runner.
- `accountSecret` and `proxyUrl` are optional at station creation and are not part of assignability: a station that passes IP verification with no stored credentials can still be leased. Provisioning/readiness is the operator's and runner's responsibility; keep a station disabled until its local proxy and browser are ready.
- Waiting tickets have no maximum wait time; they leave the queue only via assignment or member disable (or an operator cleaning the DB). Ended tickets never return to the queue.
- Audit log grows without retention limits. Add a prune job before long-running production use.
- No station deletion endpoint: disable it with `PATCH {status:"disabled"}` and keep it for audit. No account health/session checks (login validity, 2FA) in this phase.
- `accountSecret` supports a string or a JSON object; its internal schema is runner-defined and unused by this control plane.
- Windows ACL hardening is best-effort; protect the data dir with appropriate OS permissions and backups.

## Test coverage (`node --test`)

1. **FIFO queue + no double assignment** — 4 busy Google stations, queue positions, release→next assignment, simultaneous race yields one `201` and one `202`.
2. **Idempotency** — duplicate key and duplicate waiting service reuse the same ticket; no second queue entry; post-assignment replay.
3. **Lease token delivery + auth/ownership** — direct token once, concurrent first polls deliver exactly once, subsequent polls/replays omit it; other members get `403`, missing auth `401`.
4. **Renewal + auto-expiry** — renewal moves expiry by +10 min, max 60 min cap, background timer expires and promotes without an HTTP trigger.
5. **IP guard** — no assignment before heartbeat; mismatch blocks, revokes, alerts, leaves waiter waiting; blocked station cannot self-recover; admin reset/IP update + fresh heartbeat recovers.
6. **Persistence across restarts** — queued tickets, active lease, vault key/config, idempotency keys survive; no double assignment; encrypted lease token delivered once after restart.
7. **Secrets & hashing** — dummy account/proxy secrets absent from admin/status/session/lease/audit responses and from all data files; ciphertext decrypts correctly; member/station/lease token hashes verified; plaintext tokens absent on disk.
8. **Public status shape** — minimal keys, all six station states, per-service queue lengths, FIFO admin queue, no IPs/account labels/member names/tokens.
9. **Admin fail-closed + lifecycle** — blank admin token throws in `createServer` (CLI missing-env refusal was also verified by a smoke run); role scoping; validation errors do not echo proxy credentials; station token rotation; member disable revoke/promote; force-release; station enable/disable lease handling; method/route errors.
10. **Freshness window** — an `active` station whose matching heartbeat is older than 5 minutes is not assigned after a release; admin view shows `assignable:false`, public state is `offline`, and only a fresh heartbeat promotes the waiter.
