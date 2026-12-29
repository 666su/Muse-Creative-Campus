// Electron network transport for Telegram Bot API requests.
//
// A transport instance caches one disposable, non-persistent Electron Session
// per distinct proxy configuration (the cache key hashes the full proxy URL,
// including credentials, so different proxy auth never shares a Session). The
// proxy is applied once per Session; long-polling and normal sends reuse it.
// Per-request cleanup aborts only that ClientRequest. It never calls
// closeAllConnections/clearStorageData, which would disrupt parallel polling
// and sends. Proxy credentials are answered through ClientRequest's `login`
// event and are never written to logs.
import { createHash } from 'node:crypto';

const MAX_CACHED_SESSIONS = 8;

export function createElectronTelegramTransport({ net, session, randomUUID }) {
  if (!net || typeof net.request !== 'function') throw new Error('Electron net API 不可用。');
  if (!session || typeof session.fromPartition !== 'function') throw new Error('Electron session API 不可用。');
  if (typeof randomUUID !== 'function') throw new Error('randomUUID 不可用。');

  const sessions = new Map(); // sha256(proxy config incl. auth) -> { session, ready }

  function proxyConfigKey(proxy) {
    return createHash('sha256').update(proxy ? proxy.href : 'direct').digest('hex');
  }

  async function getSession(proxy) {
    const key = proxyConfigKey(proxy);
    let entry = sessions.get(key);
    if (entry) {
      // Refresh LRU order without retaining the raw proxy URL or credentials.
      sessions.delete(key);
      sessions.set(key, entry);
      await entry.ready;
      return entry.session;
    }
    const partition = `muse-telegram-${randomUUID()}`;
    const ses = session.fromPartition(partition, { cache: false });
    const ready = (async () => {
      if (proxy) {
        const proxyRules = `${proxy.protocol}//${proxy.host}`;
        await ses.setProxy({ mode: 'fixed_servers', proxyRules, proxyBypassRules: '' });
      } else {
        await ses.setProxy({ mode: 'direct' });
      }
    })();
    entry = { session: ses, ready };
    sessions.set(key, entry);
    if (sessions.size > MAX_CACHED_SESSIONS) {
      const oldest = sessions.keys().next().value;
      if (oldest && oldest !== key) sessions.delete(oldest);
    }
    try {
      await ready;
    } catch (error) {
      if (sessions.get(key) === entry) sessions.delete(key);
      throw error;
    }
    return ses;
  }

  const transport = async function transport({
    url,
    method = 'POST',
    headers = {},
    body = '',
    proxyUrl = '',
    timeoutMs = 15000,
    signal = null,
  } = {}) {
    const abortError = () => {
      const error = new Error('Telegram 请求已取消。');
      error.name = 'AbortError';
      return error;
    };
    if (signal?.aborted) throw abortError();
    let proxy = null;
    if (proxyUrl) {
      try {
        proxy = new URL(proxyUrl);
      } catch {
        throw new Error('Telegram 代理地址无效。');
      }
      if (!['http:', 'https:'].includes(proxy.protocol)) {
        throw new Error('Telegram 代理只支持 http:// 或 https://。');
      }
    }
    const ses = await getSession(proxy);
    if (signal?.aborted) throw abortError();
    let activeRequest = null;
    let timer = null;
    let settled = false;
    let rejectActive = null;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { activeRequest?.abort(); } catch { /* ignore */ }
      rejectActive?.(abortError());
    };

    try {
      return await new Promise((resolve, reject) => {
        rejectActive = reject;
        if (signal?.aborted) {
          finish(reject, abortError());
          return;
        }
        let loginAttempts = 0;
        let size = 0;
        const chunks = [];
        const maxBodyBytes = 64 * 1024;
        const fail = (error) => finish(reject, error);
        const request = net.request({
          url,
          method,
          session: ses,
          redirect: 'manual',
          cache: 'no-store',
          useSessionCookies: false,
          headers,
        });
        activeRequest = request;
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        request.on('login', (authInfo, callback) => {
          if (proxy && authInfo?.isProxy && loginAttempts < 2) {
            loginAttempts += 1;
            try {
              callback(
                decodeURIComponent(proxy.username || ''),
                decodeURIComponent(proxy.password || ''),
              );
            } catch {
              callback();
            }
            return;
          }
          callback();
        });
        request.on('redirect', () => {
          fail(new Error('Telegram API 返回了重定向，已阻止跟随。'));
          try { request.abort(); } catch { /* ignore */ }
        });
        request.on('response', (response) => {
          const status = response.statusCode || 0;
          response.on('data', (chunk) => {
            size += chunk.length;
            if (size > maxBodyBytes) {
              fail(new Error('Telegram API 返回内容过大，已停止读取。'));
              try { request.abort(); } catch { /* ignore */ }
              return;
            }
            chunks.push(chunk);
          });
          response.on('error', (error) => fail(error));
          response.on('end', () => {
            finish(resolve, {
              status,
              text: Buffer.concat(chunks).toString('utf8'),
            });
          });
        });
        request.on('error', (error) => fail(error));
        timer = setTimeout(() => {
          fail(new Error(`Telegram 请求超时（${Math.round(timeoutMs / 1000)} 秒）。`));
          try { request.abort(); } catch { /* ignore */ }
        }, Math.max(1000, Number(timeoutMs) || 15000));
        if (body) request.write(body);
        request.end();
      });
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      try { activeRequest?.abort(); } catch { /* ignore */ }
      activeRequest = null;
    }
  };
  transport.dispose = () => {
    sessions.clear();
  };
  return transport;
}
