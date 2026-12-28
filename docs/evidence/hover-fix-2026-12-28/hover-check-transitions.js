(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const canvas = document.getElementById('world');
  const snap = () => window.__CAMPUS_OVERVIEW__.snapshot();
  const count = () => document.querySelectorAll('#labels .member-label.is-visible').length;
  const out = {};
  let rect = canvas.getBoundingClientRect();
  const pick = () => [...document.querySelectorAll('#labels .member-label:not(.is-zone-hidden)')]
    .map(el => ({ id: el.dataset.memberId, x: parseFloat(el.style.left), y: parseFloat(el.style.top) }))
    .filter(c => Number.isFinite(c.x) && Number.isFinite(c.y) && c.x > 20 && c.y > 20 && c.x < rect.width - 20 && c.y < rect.height - 20)[0];
  const fire = (type, target, extra = {}) => canvas.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 15,
    clientX: rect.left + target.x, clientY: rect.top + target.y, ...extra,
  }));
  let target = pick();
  fire('pointermove', target);
  await sleep(150);
  out.hover = { labels: count(), hover: snap().hoverMemberId };
  fire('pointerdown', target);
  fire('pointermove', { x: target.x + 40, y: target.y + 16 }, { buttons: 1 });
  await sleep(80);
  out.duringDrag = { labels: count(), hover: snap().hoverMemberId };
  fire('pointerup', { x: target.x + 40, y: target.y + 16 });
  await sleep(200);
  out.afterDrag = { labels: count(), hover: snap().hoverMemberId };
  document.getElementById('reset-camera').click();
  await sleep(300);
  rect = canvas.getBoundingClientRect();
  target = pick();
  fire('pointermove', target);
  await sleep(150);
  out.beforeScroll = { labels: count(), hover: snap().hoverMemberId };
  window.dispatchEvent(new Event('scroll'));
  await sleep(150);
  out.afterScroll = { labels: count(), hover: snap().hoverMemberId };
  fire('pointermove', target);
  await sleep(150);
  window.dispatchEvent(new Event('blur'));
  await sleep(150);
  out.afterBlur = { labels: count(), hover: snap().hoverMemberId };
  fire('pointermove', target);
  await sleep(150);
  out.beforeZoneChange = { labels: count(), hover: snap().hoverMemberId };
  const floor = document.querySelector('#ov-floor-nav [data-zone^="company:"]');
  floor.click();
  await sleep(600);
  out.afterZoneChange = { zone: snap().zone, labels: count(), hover: snap().hoverMemberId };
  return out;
})()
