// Muse Creative Campus — loopback host.
// Serves the 3D campus frontend + public vendor/assets, and proxies same-origin
// /api/campus/* and /api/account-station/status to their loopback services.
// No secrets are logged or forwarded beyond the configured loopback endpoints.
//
// Exported as createCampusHost() so the Electron desktop app can run the host
// in-process; running this file directly keeps the standalone CLI behaviour.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const defaultFrontendDir = path.resolve(process.env.CAMPUS_FRONTEND_DIR || path.join(projectRoot, "campus", "frontend"));
const defaultPublicDir = path.resolve(projectRoot, "public");
const defaultBackendUrl = process.env.CAMPUS_BACKEND_URL || "http://127.0.0.1:47961";
const defaultStationUrl = process.env.ACCOUNT_STATION_URL || "http://127.0.0.1:47820";

const mime = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8", ".ico": "image/x-icon", ".woff2": "font/woff2",
};

function safeJoin(root, requestPath) {
  const clean = decodeURIComponent(requestPath.split("?")[0]).replace(/^\/+/, "");
  const resolved = path.resolve(root, clean);
  return resolved === root || resolved.startsWith(root + path.sep) ? resolved : null;
}

async function sendFile(res, file, method) {
  let info;
  try { info = await fs.promises.stat(file); } catch { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); res.end("not found"); return; }
  if (!info.isFile()) { res.writeHead(404); res.end("not found"); return; }
  res.writeHead(200, {
    "Content-Type": mime[path.extname(file).toLowerCase()] || "application/octet-stream",
    "Content-Length": info.size,
    "Cache-Control": path.extname(file) === ".html" ? "no-cache" : "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  if (method === "HEAD") { res.end(); return; }
  fs.createReadStream(file).pipe(res);
}

async function readBody(req, limit = 64 * 1024) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function proxyJson(res, target, { method = "GET", headers = {}, body, timeout = 3000 } = {}) {
  try {
    const upstream = await fetch(target, { method, headers, body, signal: AbortSignal.timeout(timeout), redirect: "error" });
    const text = await upstream.text();
    res.writeHead(upstream.status, {
      "Content-Type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(text);
  } catch (error) {
    res.writeHead(502, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ error: "campus service unavailable", detail: String(error?.code || error?.name || "upstream_error") }));
  }
}

function isLoopbackAddress(address) {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(String(address || ""));
}

/**
 * Only a real local browser/desktop request to the valid loopback Host may
 * receive server-side owner auth injection or the local-operator token swap.
 * This blocks external pages from borrowing the loopback host via DNS
 * rebinding, cross-site GETs, image/form navigations or cross-site writes.
 */
function isTrustedLocalRequest(req) {
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return false;
  const hostHeader = String(req.headers.host || "").trim();
  if (!hostHeader) return false;
  let hostUrl;
  try { hostUrl = new URL(`http://${hostHeader}`); } catch { return false; }
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostUrl.hostname)) return false;
  if (hostUrl.username || hostUrl.password || hostUrl.pathname !== "/" || hostUrl.search || hostUrl.hash) return false;
  const localPort = Number(req.socket?.localPort);
  const hostPort = hostUrl.port ? Number(hostUrl.port) : 80;
  if (Number.isInteger(localPort) && localPort > 0 && hostPort !== localPort) return false;
  const origin = req.headers.origin;
  if (origin) {
    let originUrl;
    try { originUrl = new URL(String(origin)); } catch { return false; }
    if (originUrl.origin !== hostUrl.origin) return false;
  }
  const referer = req.headers.referer;
  if (referer) {
    let refererUrl;
    try { refererUrl = new URL(String(referer)); } catch { return false; }
    if (refererUrl.origin !== hostUrl.origin) return false;
  }
  const fetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (fetchSite && !["same-origin", "none"].includes(fetchSite)) return false;
  return true;
}

/**
 * Create the loopback campus host server (not yet listening).
 * Options: frontendDir, publicDir, backendUrl, stationUrl.
 * Optional remote-authority auth bridge: when backendToken and
 * localOperatorToken are both set, a renderer request carrying the local
 * desktop operator token is forwarded with the server-side backend token.
 * The backend owner token is never returned to the renderer.
 */
export function createCampusHost({
  frontendDir = defaultFrontendDir,
  publicDir = defaultPublicDir,
  backendUrl = defaultBackendUrl,
  stationUrl = defaultStationUrl,
  backendToken = "",
  localOperatorToken = "",
  remoteAuthority = false,
} = {}) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = url.pathname;
    const method = req.method || "GET";
    try {
      if (remoteAuthority && pathname.startsWith("/api/campus/") && !pathname.startsWith("/api/campus/org/")) {
        if (pathname === "/api/campus/account-station") {
          if (method !== "GET" && method !== "HEAD") {
            res.writeHead(405, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify({ error: "method not allowed" }));
            return;
          }
          // Shared account station stays a local desktop adapter in remote mode.
          await proxyJson(res, stationUrl.replace(/\/+$/, "") + "/api/status", { method });
          return;
        }
        res.writeHead(503, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(JSON.stringify({
          error: "remote_campus_route_unavailable",
          detail: "Remote office-authority mode only exposes /api/campus/org/* on the remote root server; content hall, Muse work status and other non-org campus APIs are not available. Shared account station remains local.",
        }));
        return;
      }
      if (pathname.startsWith("/api/campus/") || pathname.startsWith("/api/office/")) {
        if (!["GET", "POST", "PATCH", "PUT", "DELETE", "HEAD"].includes(method)) { res.writeHead(405); res.end(); return; }
        const headers = {};
        for (const name of ["content-type", "authorization", "accept", "idempotency-key", "x-muse-id", "x-campus-actor"]) {
          if (req.headers[name]) headers[name] = req.headers[name];
        }
        const isOrgPath = pathname.startsWith("/api/campus/org/");
        if (backendToken && isOrgPath && isTrustedLocalRequest(req)) {
          if (!headers.authorization && (method === "GET" || method === "HEAD")) {
            // Read-only organization projection: the loopback host authenticates
            // server-side so the renderer never receives the remote owner token.
            headers.authorization = `Bearer ${backendToken}`;
          } else if (localOperatorToken && headers.authorization === `Bearer ${localOperatorToken}`) {
            // Desktop operator credential: swap the local-only token for the
            // server-side remote owner token only for the new org routes.
            headers.authorization = `Bearer ${backendToken}`;
          }
        }
        let body;
        if (!["GET", "HEAD"].includes(method)) {
          const raw = await readBody(req);
          body = raw.length ? raw : undefined;
        }
        await proxyJson(res, backendUrl.replace(/\/+$/, "") + pathname + url.search, { method, headers, body, timeout: 8000 });
        return;
      }
      if (pathname === "/api/account-station/status") {
        if (method !== "GET" && method !== "HEAD") {
          res.writeHead(405, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(JSON.stringify({ error: "method not allowed" }));
          return;
        }
        await proxyJson(res, stationUrl.replace(/\/+$/, "") + "/api/status");
        return;
      }
      if (pathname === "/api/health") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ ok: true, service: "muse-creative-campus-host", frontend: frontendDir, backend: backendUrl }));
        return;
      }
      if (method !== "GET" && method !== "HEAD") { res.writeHead(405); res.end("method not allowed"); return; }
      let file;
      if (pathname === "/") {
        file = path.join(frontendDir, "index.html");
      } else if (pathname.startsWith("/office/")) {
        // Stable per-Muse office route contract: the preview entry reads the key
        // from the path and loads only that single office from the minimal API.
        file = path.join(frontendDir, "org-preview.html");
      } else if (pathname.startsWith("/preview/")) {
        // Controlled reuse of the copied cloud-office UI/org-view assets without
        // exposing the full owner snapshot or an owner token.
        file = safeJoin(publicDir, pathname.slice("/preview/".length));
      } else if (pathname.startsWith("/vendor/") || pathname.startsWith("/assets/")) {
        file = safeJoin(publicDir, pathname);
      } else {
        file = safeJoin(frontendDir, pathname);
      }
      if (!file) { res.writeHead(400); res.end("bad path"); return; }
      await sendFile(res, file, method);
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(error?.status || 500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: error?.status === 413 ? "body too large" : "host error" }));
      } else res.destroy();
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.CAMPUS_HOST_PORT || 47962);
  const host = process.env.CAMPUS_HOST || "127.0.0.1";
  const server = createCampusHost({
    frontendDir: defaultFrontendDir,
    publicDir: defaultPublicDir,
    backendUrl: defaultBackendUrl,
    stationUrl: defaultStationUrl,
  });
  server.listen(port, host, () => {
    console.log(`Muse Creative Campus host: http://${host}:${port}/`);
    console.log(`  frontend: ${defaultFrontendDir}`);
    console.log(`  backend:  ${defaultBackendUrl}`);
    console.log(`  station:  ${defaultStationUrl}`);
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
}
