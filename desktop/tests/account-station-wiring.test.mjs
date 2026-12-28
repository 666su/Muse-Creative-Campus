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

test('desktop main passes the same loopback station origin to backend and host', () => {
  const mainSource = fs.readFileSync(path.join(projectRoot, 'desktop/main.mjs'), 'utf8');
  assert.match(mainSource, /import \{ DESKTOP_ACCOUNT_STATION_URL \} from '\.\/station-endpoint\.mjs';/);
  assert.match(mainSource, /accountStationUrl: DESKTOP_ACCOUNT_STATION_URL,/);
  assert.match(mainSource, /stationUrl: DESKTOP_ACCOUNT_STATION_URL,/);
  assert.doesNotMatch(mainSource, /accountStationUrl:\s*null/);
  assert.doesNotMatch(mainSource, /stationUrl:\s*['"]http/);

  const hostSource = fs.readFileSync(path.join(projectRoot, 'campus/host/server.mjs'), 'utf8');
  assert.match(hostSource, /pathname === "\/api\/account-station\/status"/);
  assert.match(hostSource, /method !== "GET" && method !== "HEAD"[\s\S]*?res\.writeHead\(405/);
});
