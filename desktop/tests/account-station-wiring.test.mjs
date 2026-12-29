import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ACCOUNT_STATION_URL,
  DESKTOP_ACCOUNT_STATION_URL,
  isLoopbackHost,
  resolveDesktopAccountStationUrl,
} from '../station-endpoint.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');

test('desktop account-station endpoint stays on the authorized loopback origin', () => {
  assert.equal(DEFAULT_ACCOUNT_STATION_URL, 'http://127.0.0.1:47820');
  assert.equal(DESKTOP_ACCOUNT_STATION_URL, 'http://127.0.0.1:47820');
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('localhost'), true);
  assert.equal(isLoopbackHost('[::1]'), true);
  assert.equal(isLoopbackHost('192.168.1.10'), false);
  assert.equal(isLoopbackHost('example.com'), false);

  assert.equal(resolveDesktopAccountStationUrl('http://127.0.0.1:47820/'), 'http://127.0.0.1:47820');
  assert.equal(resolveDesktopAccountStationUrl('http://localhost:47820'), 'http://localhost:47820');
  assert.equal(resolveDesktopAccountStationUrl('http://[::1]:47820'), 'http://[::1]:47820');
  assert.equal(resolveDesktopAccountStationUrl(''), null);

  for (const bad of [
    'https://127.0.0.1:47820',
    'http://192.168.1.10:47820',
    'http://example.com:47820',
    'http://user:pass@127.0.0.1:47820',
    'http://127.0.0.1:47820/?x=1',
    'http://127.0.0.1:47820/path',
    'not a url',
  ]) {
    assert.throws(() => resolveDesktopAccountStationUrl(bad), /desktop account-station URL/, bad);
  }
});

test('desktop main starts the station control plane and passes the same loopback origin to backend and host', () => {
  const mainSource = fs.readFileSync(path.join(projectRoot, 'desktop/main.mjs'), 'utf8');
  assert.match(mainSource, /import \{ closeAccountStationServer, readOrCreateStationAdminToken, startAccountStationServer \} from '\.\/account-station-host\.mjs';/);
  assert.match(mainSource, /import \{ createStationService \} from '\.\/station-service\.mjs';/);
  assert.match(mainSource, /await startAccountStationServer\(\{/);
  assert.match(mainSource, /accountStationOrigin = started\.origin;/);
  assert.match(mainSource, /const stationUrl = accountStationOrigin \|\| 'http:\/\/127\.0\.0\.1:47820';/);
  assert.match(mainSource, /accountStationUrl: stationUrl,/);
  assert.match(mainSource, /stationUrl,/);
  assert.doesNotMatch(mainSource, /accountStationUrl:\s*null/);
  assert.doesNotMatch(mainSource, /stationUrl:\s*['"]http/);
  for (const channel of [
    'station:overview', 'station:create', 'station:update', 'station:rotate-token',
    'station:restart-runner', 'station:create-member', 'station:update-member',
    'station:force-release', 'station:borrow-status', 'station:borrow', 'station:renew', 'station:release',
  ]) {
    assert.ok(mainSource.includes(`'${channel}'`), `missing IPC channel ${channel}`);
  }
  assert.match(mainSource, /if \(!isTrustedCampusSender\(event\)\) return \{ ok: false, error: 'untrusted_caller' \};/);

  const hostSource = fs.readFileSync(path.join(projectRoot, 'campus/host/server.mjs'), 'utf8');
  assert.match(hostSource, /pathname === "\/api\/account-station\/status"/);
  assert.match(hostSource, /method !== "GET" && method !== "HEAD"[\s\S]*?res\.writeHead\(405/);
});

test('campus preload exposes the narrow station bridge without tokens or secrets', () => {
  const preload = fs.readFileSync(path.join(projectRoot, 'desktop/preload-campus.cjs'), 'utf8');
  assert.match(preload, /station: \{/);
  for (const method of [
    'overview', 'createStation', 'updateStation', 'rotateStationToken', 'restartRunner',
    'createMember', 'updateMember', 'forceRelease', 'borrowStatus', 'borrow', 'renew', 'release',
  ]) {
    assert.match(preload, new RegExp(`${method}:`), `missing station bridge method ${method}`);
  }
  assert.doesNotMatch(preload, /stationAdminToken|MAS_ADMIN_TOKEN|account-station-admin-token|proxyUrl\s*:/);
  assert.match(preload, /ipcRenderer\.invoke\('station:overview'\)/);
});
