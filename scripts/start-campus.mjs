// Muse Creative Campus — local dev/run launcher.
// Starts the campus backend, shared-account station control plane and the
// loopback campus host. Tokens are generated locally and never printed.
//
// The campus chain is deliberately isolated from the legacy root MCC service:
// child processes never inherit MCC_* paths/ports/credentials, and the campus
// office database lives under the campus data root.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const node = process.execPath;

const STRIPPED_CHILD_ENV = [
  /^MCC_/,
  /^CAMPUS_/,
  /^MAS_/,
  /^ACCOUNT_STATION_URL$/,
];

/**
 * Build the environment for campus children. Legacy root MCC_* variables are
 * never forwarded, and campus/station variables are supplied explicitly by the
 * launcher below so an old shell environment cannot silently redirect paths,
 * ports or credentials.
 */
export function sanitizeChildEnv(source = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(source)) {
    if (STRIPPED_CHILD_ENV.some((pattern) => pattern.test(key))) continue;
    env[key] = value;
  }
  return env;
}

export function resolveCampusLaunchEnv(source = process.env) {
  const dataRoot = path.resolve(source.CAMPUS_DATA_ROOT || path.join(
    source.LOCALAPPDATA || path.join(os.homedir(), ".local", "share"),
    "Muse-Creative-Campus", "dev",
  ));
  const stationPort = Number(source.MAS_PORT || 47820);
  const campusPort = Number(source.CAMPUS_PORT || 47961);
  const hostPort = Number(source.CAMPUS_HOST_PORT || 47962);
  return {
    dataRoot,
    stationPort,
    campusPort,
    hostPort,
    officeSource: source.CAMPUS_ORG_SOURCE || "unconfigured",
    stationUrl: `http://127.0.0.1:${stationPort}`,
  };
}

function main() {
  const { dataRoot, stationPort, campusPort, hostPort, officeSource, stationUrl } = resolveCampusLaunchEnv(process.env);
  fs.mkdirSync(dataRoot, { recursive: true, mode: 0o700 });

  const tokenFile = path.join(dataRoot, "tokens.json");
  let tokens = {};
  try { tokens = JSON.parse(fs.readFileSync(tokenFile, "utf8")); } catch {}
  let changed = false;
  for (const key of ["campusAdmin", "stationAdmin"]) {
    if (typeof tokens[key] !== "string" || tokens[key].length < 32) {
      tokens[key] = crypto.randomBytes(32).toString("hex");
      changed = true;
    }
  }
  if (changed) {
    fs.writeFileSync(tokenFile, JSON.stringify(tokens, null, 2), { encoding: "utf8", mode: 0o600 });
    try { fs.chmodSync(tokenFile, 0o600); } catch {}
  }

  const baseEnv = sanitizeChildEnv(process.env);
  const children = [];
  let stopping = false;

  function start(name, script, env, extraArgs = []) {
    const file = path.join(root, script);
    if (!fs.existsSync(file)) {
      console.error(`[campus] missing ${name}: ${file}`);
      return null;
    }
    const child = spawn(node, [file, ...extraArgs], {
      cwd: path.dirname(file),
      env: { ...baseEnv, ...env },
      stdio: ["ignore", "inherit", "inherit"],
      windowsHide: true,
    });
    child.on("exit", (code, signal) => {
      if (stopping) return;
      console.error(`[campus] ${name} exited (${signal || code}); shutting down`);
      shutdown(code ?? 1);
    });
    children.push({ name, child });
    return child;
  }

  function shutdown(code = 0) {
    if (stopping) return;
    stopping = true;
    for (const { child } of children) {
      if (!child.killed) {
        try { child.kill(); } catch {}
      }
    }
    setTimeout(() => process.exit(code), 1200).unref();
  }
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => shutdown(0));

  const campusDataDir = path.join(dataRoot, "campus");
  const officeDbPath = path.join(campusDataDir, "office.sqlite3");

  start("account-station", "account-station/src/server.js", {
    PORT: String(stationPort),
    MAS_ADMIN_TOKEN: tokens.stationAdmin,
    MAS_DATA_DIR: path.join(dataRoot, "account-station"),
  });
  start("campus-backend", "campus/backend/src/server.js", {
    CAMPUS_PORT: String(campusPort),
    CAMPUS_ADMIN_TOKEN: tokens.campusAdmin,
    CAMPUS_DATA_DIR: campusDataDir,
    CAMPUS_OFFICE_DB: officeDbPath,
    CAMPUS_ORG_SOURCE: officeSource,
    ACCOUNT_STATION_URL: stationUrl,
  });
  start("campus-host", "campus/host/server.mjs", {
    CAMPUS_HOST_PORT: String(hostPort),
    CAMPUS_BACKEND_URL: `http://127.0.0.1:${campusPort}`,
    ACCOUNT_STATION_URL: stationUrl,
  });

  const url = `http://127.0.0.1:${hostPort}/`;
  console.log(`[campus] opening ${url}`);
  console.log(`[campus] local data: ${dataRoot}`);
  console.log(`[campus] office db: ${officeDbPath} (source: ${officeSource})`);
  console.log(`[campus] admin/write tokens are stored locally in tokens.json (not printed)`);
  if (process.argv.includes("--open")) {
    // Prefer a real Chrome app window (not WebView2/Edge) for the campus UI.
    const chromeCandidates = [
      process.env.CHROME_PATH,
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ].filter(Boolean);
    const chrome = chromeCandidates.find(candidate => { try { return fs.existsSync(candidate); } catch { return false; } });
    if (chrome) {
      const profile = path.join(dataRoot, "chrome-campus");
      const opener = spawn(chrome, [
        `--app=${url}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
        "--window-size=1440,960", "--disable-features=Translate",
      ], { stdio: "ignore", detached: true, windowsHide: false });
      opener.on("error", () => console.log(`[campus] Chrome could not open; open this URL manually: ${url}`));
      opener.unref();
    } else {
      const command = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
      const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
      const opener = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true });
      opener.on("error", () => console.log(`[campus] open this URL manually: ${url}`));
      opener.unref();
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
