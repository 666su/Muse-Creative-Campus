// Electron network transport for Telegram Bot API requests.
//
// Uses a disposable in-memory Session so the configured HTTP/HTTPS proxy is
// applied only to Telegram traffic and never falls back to a different route
// silently. Proxy credentials embedded in the proxy URL are answered through
// ClientRequest's `login` event and are not written to logs.
export function createElectronTelegramTransport({ net, session, randomUUID }) {
  if (!net || typeof net.request !== 'function') throw new Error('Electron net API 不可用。');
  if (!session || typeof session.fromPartition !== 'function') throw new Error('Electron session API 不可用。');
  if (typeof randomUUID !== 'function') throw new Error('randomUUID 不可用。');

  return async function transport({
    url,
    method = 'POST',
    headers = {},
    body = '',
    proxyUrl = '',
    timeoutMs = 15000,
  } = {}) {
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
    const partition = `muse-telegram-${randomUUID()}`;
    const ses = session.fromPartition(partition, { cache: false });
    let activeRequest = null;
    let timer = null;
    let cleanedUp = false;

    const cleanup = async () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (timer) clearTimeout(timer);
      try { activeRequest?.abort(); } catch { /* ignore */ }
      try { await ses.closeAllConnections?.(); } catch { /* ignore */ }
      try { await ses.clearStorageData?.(); } catch { /* ignore */ }
    };

    try {
      if (proxy) {
        const proxyRules = `${proxy.protocol}//${proxy.host}`;
        await ses.setProxy({ mode: 'fixed_servers', proxyRules, proxyBypassRules: '' });
      } else {
        await ses.setProxy({ mode: 'direct' });
      }
      return await new Promise((resolve, reject) => {
        let settled = false;
        let loginAttempts = 0;
        let size = 0;
        const chunks = [];
        const maxBodyBytes = 64 * 1024;
        const finish = (fn, value) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          fn(value);
        };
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
      activeRequest = null;
      await cleanup();
    }
  };
}
