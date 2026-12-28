// Single loopback endpoint shared by the desktop campus backend and host.
//
// Both surfaces must read the same authorized account-station control plane:
//   - campus backend: /api/campus/account-station (sanitized summary)
//   - loopback host:  /api/account-station/status (read-only Host proxy)
// Keeping one loopback-only constant here prevents the two surfaces from
// silently pointing at different station URLs.

export const DEFAULT_ACCOUNT_STATION_URL = 'http://127.0.0.1:47820';

export function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

/**
 * Validate and normalize the desktop account-station base URL.
 * Only plain HTTP loopback origins without credentials/query/fragment are
 * accepted. Returns null for an empty value.
 */
export function resolveDesktopAccountStationUrl(raw = DEFAULT_ACCOUNT_STATION_URL) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('desktop account-station URL must be a valid http loopback URL');
  }
  if (url.protocol !== 'http:') {
    throw new Error('desktop account-station URL must use http on a loopback address');
  }
  if (url.username || url.password) {
    throw new Error('desktop account-station URL must not contain credentials');
  }
  if (url.search || url.hash) {
    throw new Error('desktop account-station URL must not contain a query string or fragment');
  }
  if (!isLoopbackHost(url.hostname)) {
    throw new Error('desktop account-station URL must target a loopback address');
  }
  if (url.pathname && url.pathname !== '/') {
    throw new Error('desktop account-station URL must be an origin without a path');
  }
  return `${url.protocol}//${url.host}`;
}

export const DESKTOP_ACCOUNT_STATION_URL = resolveDesktopAccountStationUrl(DEFAULT_ACCOUNT_STATION_URL);
