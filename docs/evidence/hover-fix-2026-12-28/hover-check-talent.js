(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const canvas = document.getElementById('world');
  const snap = () => window.__CAMPUS_OVERVIEW__.snapshot();
  const count = () => document.querySelectorAll('#labels .member-label.is-visible').length;
  const nav = document.querySelector('#ov-nav [data-zone="talent"]');
  if (nav && snap().zone !== 'talent') { nav.click(); await sleep(600); }
  const out = { zone: snap().zone, defaultLabels: count() };
  for (let i = 0; i < 4; i += 1) document.getElementById('zoom-in').click();
  await sleep(200);
  out.afterFourZoomLabels = count();
  out.afterFourZoomHover = snap().hoverMemberId;
  document.getElementById('reset-camera').click();
  await sleep(300);
  const rect = canvas.getBoundingClientRect();
  const pick = () => [...document.querySelectorAll('#labels .member-label.is-talent:not(.is-zone-hidden)')]
    .map(el => ({ el, id: el.dataset.memberId, key: el.dataset.officeKey, x: parseFloat(el.style.left), y: parseFloat(el.style.top) }))
    .filter(c => Number.isFinite(c.x) && Number.isFinite(c.y) && c.x > 20 && c.y > 20 && c.x < rect.width - 20 && c.y < rect.height - 20);
  const candidates = pick();
  const clickTarget = candidates[0];
  out.candidateCount = candidates.length;
  out.clickTarget = clickTarget ? { id: clickTarget.id, x: clickTarget.x, y: clickTarget.y } : null;
  const fire = (type, target, extra = {}) => canvas.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 11,
    clientX: rect.left + target.x, clientY: rect.top + target.y, ...extra,
  }));
  if (clickTarget) {
    fire('pointerdown', clickTarget);
    await sleep(30);
    fire('pointerup', clickTarget);
    await sleep(250);
  }
  out.afterClick = { labels: count(), selected: snap().selectedMemberId, hover: snap().hoverMemberId };
  document.getElementById('reset-camera').click();
  await sleep(300);
  const hoverRect = canvas.getBoundingClientRect();
  const hoverCandidates = [...document.querySelectorAll('#labels .member-label.is-talent:not(.is-zone-hidden)')]
    .map(el => ({ id: el.dataset.memberId, key: el.dataset.officeKey, x: parseFloat(el.style.left), y: parseFloat(el.style.top) }))
    .filter(c => Number.isFinite(c.x) && Number.isFinite(c.y) && c.x > 20 && c.y > 20 && c.x < hoverRect.width - 20 && c.y < hoverRect.height - 20);
  const hoverTarget = hoverCandidates[0];
  window.__hoverCheck = { target: hoverTarget, rect: { left: hoverRect.left, top: hoverRect.top, width: hoverRect.width, height: hoverRect.height } };
  if (hoverTarget) {
    canvas.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 11,
      clientX: hoverRect.left + hoverTarget.x, clientY: hoverRect.top + hoverTarget.y,
    }));
    await sleep(180);
  }
  out.hover = { labels: count(), hover: snap().hoverMemberId, target: hoverTarget ? hoverTarget.id : null };
  return out;
})()
