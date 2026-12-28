(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const canvas = document.getElementById('world');
  const snap = () => window.__CAMPUS_OVERVIEW__.snapshot();
  const count = () => document.querySelectorAll('#labels .member-label.is-visible').length;
  const out = {};
  const h = window.__hoverCheck;
  const ev = (type, x, y, extra = {}) => canvas.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 7,
    clientX: h.rect.left + x, clientY: h.rect.top + y, ...extra,
  }));
  out.start = { labels: count(), hover: snap().hoverMemberId };
  ev('pointermove', 4, 4);
  await sleep(150);
  out.afterMoveAway = { labels: count(), hover: snap().hoverMemberId };
  ev('pointermove', h.target.x, h.target.y);
  await sleep(150);
  out.afterHoverAgain = { labels: count(), hover: snap().hoverMemberId };
  canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -120, clientX: h.rect.left + h.target.x, clientY: h.rect.top + h.target.y }));
  await sleep(150);
  out.afterWheel = { labels: count(), hover: snap().hoverMemberId };
  ev('pointermove', h.target.x, h.target.y);
  await sleep(150);
  canvas.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false, pointerType: 'mouse', pointerId: 7 }));
  await sleep(150);
  out.afterPointerLeave = { labels: count(), hover: snap().hoverMemberId };
  ev('pointermove', h.target.x, h.target.y);
  await sleep(150);
  canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 9, clientX: h.rect.left + h.target.x, clientY: h.rect.top + h.target.y }));
  canvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 9, clientX: h.rect.left + h.target.x, clientY: h.rect.top + h.target.y }));
  await sleep(250);
  out.afterTouchTap = { labels: count(), hover: snap().hoverMemberId, selected: snap().selectedMemberId };
  return out;
})()
