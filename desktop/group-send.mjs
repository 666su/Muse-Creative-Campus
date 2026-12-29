// Group-send helpers for Muse cloud chats.
//
// A submission is never reported as confirmed merely because text was typed
// and Enter was pressed. With no reliable, correlatable page evidence a send is
// recorded as "attempted" (pending manual confirmation) and is not retried
// automatically, because an uncertain submission may already have reached the
// cloud chat.
import { sanitizeErrorText } from './account-environment.mjs';

export function dedupeGroupAccountIds(rawIds) {
  const list = Array.isArray(rawIds) ? rawIds : [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const id = String(raw ?? '').trim().toLowerCase();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function summarizeGroupSendResults(results) {
  const list = Array.isArray(results) ? results : [];
  let confirmed = 0;
  let attempted = 0;
  let failed = 0;
  for (const result of list) {
    const status = typeof result?.status === 'string'
      ? result.status
      : (result?.ok === true ? 'confirmed' : 'failed');
    if (status === 'confirmed') confirmed += 1;
    else if (status === 'attempted' || status === 'pending') attempted += 1;
    else failed += 1;
  }
  return {
    confirmed,
    attempted,
    failed,
    total: list.length,
    ok: list.length > 0 && confirmed === list.length,
  };
}

const COMPOSER_PROBE = `(() => {
  const ta = [...document.querySelectorAll('textarea,[contenteditable="true"]')]
    .find((e) => e.getClientRects().length > 0
      && (/Message/i.test(e.getAttribute('aria-label') || '')
        || /Message/i.test(e.getAttribute('placeholder') || '')));
  if (!ta) return false;
  ta.focus();
  return true;
})()`;

/**
 * Attempt to submit one message to one account's Muse cloud chat.
 *
 * @returns {Promise<{ok: boolean, status: 'confirmed'|'attempted'|'failed', pending?: boolean, confirmed?: boolean, error?: string}>}
 */
export async function sendGroupMessageToAccount(account, text, {
  openAccountWindow,
  confirmDelivery = null,
  now = () => Date.now(),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = 45000,
  pollMs = 1000,
  settleMs = 600,
} = {}) {
  const message = String(text ?? '').trim();
  if (!message) return { ok: false, status: 'failed', error: 'message_required' };
  if (typeof openAccountWindow !== 'function') return { ok: false, status: 'failed', error: 'open_failed' };
  let opened;
  try {
    opened = await openAccountWindow(account, { background: true });
  } catch (error) {
    return { ok: false, status: 'failed', error: sanitizeErrorText(error?.message || error) };
  }
  if (!opened?.ok) return { ok: false, status: 'failed', error: opened?.error || 'open_failed' };
  const wc = opened.window?.webContents;
  if (!wc
    || typeof wc.executeJavaScript !== 'function'
    || typeof wc.insertText !== 'function'
    || typeof wc.sendInputEvent !== 'function') {
    return { ok: false, status: 'failed', error: 'composer_not_found' };
  }
  const deadline = now() + Math.max(0, Number(timeoutMs) || 0);
  let ready = false;
  while (now() < deadline) {
    try {
      ready = Boolean(await wc.executeJavaScript(COMPOSER_PROBE));
      if (ready) break;
    } catch { /* page still loading */ }
    await wait(pollMs);
  }
  if (!ready) return { ok: false, status: 'failed', error: 'composer_not_found' };
  try {
    wc.insertText(message);
  } catch (error) {
    return { ok: false, status: 'failed', error: sanitizeErrorText(error?.message || error) };
  }
  await wait(settleMs);
  let submitted = false;
  try {
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    submitted = true;
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  } catch (error) {
    if (submitted) {
      // The submit key may already have been delivered; do not call this a
      // failure that invites an automatic retry.
      return {
        ok: false,
        status: 'attempted',
        pending: true,
        confirmed: false,
        error: 'confirmation_unavailable',
      };
    }
    return { ok: false, status: 'failed', error: sanitizeErrorText(error?.message || error) };
  }
  await wait(settleMs);
  if (typeof confirmDelivery === 'function') {
    try {
      const evidence = await confirmDelivery({ account, text: message, webContents: wc });
      if (evidence === true) {
        return { ok: true, status: 'confirmed', pending: false, confirmed: true };
      }
    } catch { /* absence of evidence stays attempted, never confirmed */ }
  }
  return {
    ok: false,
    status: 'attempted',
    pending: true,
    confirmed: false,
    error: 'confirmation_unavailable',
  };
}
