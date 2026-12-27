# Campus Host

Loopback-only integration host for Muse Creative Campus.

- Serves `campus/frontend/` at `/`
- Maps `/vendor/*` and `/assets/*` to project `public/`
- Proxies `/api/campus/*` to the campus backend (default `http://127.0.0.1:47961`)
- Proxies `/api/account-station/status` to the account station control plane (default `http://127.0.0.1:47820`)

Run after starting the campus backend and account station:

```powershell
node campus/host/server.mjs
# http://127.0.0.1:47962/
```

Environment: `CAMPUS_HOST_PORT` (default 47962), `CAMPUS_HOST` (default 127.0.0.1), `CAMPUS_BACKEND_URL`, `ACCOUNT_STATION_URL`, `CAMPUS_FRONTEND_DIR`.

Security: loopback binding, path traversal guard, no secret logging, no admin/credential routes are proxied by the host (only the documented status endpoint and campus API). The desktop app will embed this host later; it is not a public web server.
