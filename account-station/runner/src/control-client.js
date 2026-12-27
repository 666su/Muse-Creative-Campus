/**
 * Minimal client for the account-station control plane's station endpoints:
 *
 *   POST /api/stations/:id/heartbeat  {observedIp, agentVersion}
 *   GET  /api/stations/:id/session
 *
 * Both authenticate with the station bearer token. Errors never include the
 * token or request headers.
 */

function makeError(message, code, detail) {
  const err = new Error(message);
  err.code = code;
  if (detail !== undefined) err.detail = detail;
  return err;
}

/**
 * @param {object} options
 * @param {string} options.controlPlaneUrl
 * @param {string} options.stationId
 * @param {string} options.stationToken
 * @param {number} [options.timeoutMs]
 * @param {typeof fetch} [options.fetchImpl]
 */
export function createControlClient({
  controlPlaneUrl,
  stationId,
  stationToken,
  timeoutMs = 5_000,
  fetchImpl = globalThis.fetch,
}) {
  const baseUrl = String(controlPlaneUrl).replace(/\/+$/, '');
  const stationPath = `/api/stations/${encodeURIComponent(stationId)}`;

  async function request(method, pathname, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(baseUrl + pathname, {
        method,
        headers: {
          Authorization: `Bearer ${stationToken}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      const detail = err?.name === 'AbortError' ? 'timeout' : err?.cause?.code || err?.code || 'network_error';
      throw makeError(`control plane request failed (${detail})`, 'control_plane_unreachable', detail);
    } finally {
      clearTimeout(timer);
    }
    let text = '';
    try {
      text = await response.text();
    } catch (err) {
      const detail = err?.name === 'AbortError' ? 'timeout' : err?.code || 'body_read_error';
      throw makeError(`control plane response read failed (${detail})`, 'control_plane_unreachable', detail);
    }
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { status: response.status, ok: response.ok, body: json, text };
  }

  return {
    baseUrl,
    stationId,
    /** Send an honest heartbeat for an observed IP. Caller must only call this after IP verification matched. */
    heartbeat(observedIp, agentVersion) {
      return request('POST', `${stationPath}/heartbeat`, { observedIp, agentVersion });
    },
    /** Poll the station's current session/lease state. */
    getSession() {
      return request('GET', `${stationPath}/session`);
    },
  };
}
