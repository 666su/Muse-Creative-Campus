/**
 * Procedural canvas textures — everything in the room is drawn at runtime.
 * No image files, no external fonts, no network requests.
 */
import { makeCanvasTexture, makeRng, roundRectPath } from './three-extra.js';

/* Optional shared UI preferences: canvas copy follows the app language. */
function uiT(zh, en) {
  try {
    return typeof window !== 'undefined' && window.CampusUi && window.CampusUi.isEnglish ? en : zh;
  } catch {
    return zh;
  }
}

/* --------------------------------------------------------------------------
   Colour helpers (accept 0xRRGGBB numbers or CSS hex strings)
   -------------------------------------------------------------------------- */

function cssHex(value, fallback = '#000000') {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `#${(value & 0xffffff).toString(16).padStart(6, '0')}`;
  }
  if (typeof value === 'string' && /^#[0-9a-f]{3,8}$/i.test(value.trim())) return value.trim();
  return fallback;
}

function hexToRgb(value) {
  const hex = cssHex(value, '#000000').slice(1);
  const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex.slice(0, 6);
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function rgba(value, alpha) {
  const [r, g, b] = hexToRgb(value);
  return `rgba(${r},${g},${b},${alpha})`;
}

/* --------------------------------------------------------------------------
   Floorboards
   -------------------------------------------------------------------------- */

export function makeFloorTexture(options = {}) {
  const opts = typeof options === 'object' && options ? options : {};
  const baseColor = cssHex(opts.base, '#c69b6e');
  const tones = Array.isArray(opts.tones) && opts.tones.length
    ? opts.tones.map((tone) => cssHex(tone, '#c79c6e'))
    : ['#c79c6e', '#bd9163', '#cfa476', '#b98c5f', '#cba071', '#c29769', '#b68a5d'];
  const seed = Number.isFinite(opts.seed) ? opts.seed : 23;
  return makeCanvasTexture(
    1024,
    1024,
    (ctx, w, h) => {
      const rng = makeRng(seed);
      ctx.fillStyle = baseColor;
      ctx.fillRect(0, 0, w, h);
      const planks = 7;
      const pw = w / planks;
      for (let i = 0; i < planks; i++) {
        ctx.fillStyle = tones[i % tones.length];
        ctx.fillRect(i * pw, 0, pw + 1, h);
        for (let g = 0; g < 26; g++) {
          const gx = i * pw + rng() * pw;
          ctx.strokeStyle = `rgba(${rng() > 0.5 ? '92,60,34' : '255,238,208'},${0.035 + rng() * 0.07})`;
          ctx.lineWidth = 0.7 + rng() * 1.6;
          ctx.beginPath();
          const y0 = rng() * h;
          const len = 100 + rng() * 360;
          ctx.moveTo(gx, y0);
          ctx.bezierCurveTo(
            gx + (rng() - 0.5) * 9,
            y0 + len * 0.33,
            gx + (rng() - 0.5) * 9,
            y0 + len * 0.66,
            gx + (rng() - 0.5) * 5,
            y0 + len,
          );
          ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(84,55,32,0.34)';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(i * pw, 0);
        ctx.lineTo(i * pw, h);
        ctx.stroke();
        const joints = 2 + Math.floor(rng() * 2);
        for (let j = 0; j < joints; j++) {
          const y = ((j + 0.25 + rng() * 0.5) / joints) * h;
          ctx.strokeStyle = 'rgba(84,55,32,0.28)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(i * pw, y);
          ctx.lineTo((i + 1) * pw, y);
          ctx.stroke();
          ctx.strokeStyle = 'rgba(255,242,220,0.16)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(i * pw, y + 2);
          ctx.lineTo((i + 1) * pw, y + 2);
          ctx.stroke();
        }
        if (rng() > 0.45) {
          const kx = i * pw + pw * (0.3 + rng() * 0.4);
          const ky = rng() * h;
          const kg = ctx.createRadialGradient(kx, ky, 1, kx, ky, 15);
          kg.addColorStop(0, 'rgba(80,50,28,0.32)');
          kg.addColorStop(0.55, 'rgba(96,62,36,0.14)');
          kg.addColorStop(1, 'rgba(96,62,36,0)');
          ctx.fillStyle = kg;
          ctx.beginPath();
          ctx.ellipse(kx, ky, 10, 22, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      const sheen = ctx.createLinearGradient(0, 0, w, h);
      sheen.addColorStop(0, 'rgba(255,240,214,0.10)');
      sheen.addColorStop(0.5, 'rgba(255,240,214,0)');
      sheen.addColorStop(1, 'rgba(70,42,22,0.08)');
      ctx.fillStyle = sheen;
      ctx.fillRect(0, 0, w, h);
    },
    { repeat: [2.3, 1.85] },
  );
}

/* --------------------------------------------------------------------------
   Rug
   -------------------------------------------------------------------------- */

function drawStyledRug(ctx, w, h, { style, base, border, accentA, accentB, rng }) {
  // shared inner frame
  ctx.strokeStyle = border;
  ctx.lineWidth = 16;
  roundRectPath(ctx, 52, 48, w - 104, h - 96, 30);
  ctx.stroke();
  ctx.strokeStyle = rgba(accentA, 0.85);
  ctx.lineWidth = 4;
  roundRectPath(ctx, 76, 72, w - 152, h - 144, 22);
  ctx.stroke();

  if (style === 'stripes') {
    const colors = [accentA, border, accentB];
    const bandH = 74;
    let idx = 0;
    for (let y = 130; y < h - 130; y += bandH + 22) {
      ctx.fillStyle = rgba(colors[idx % colors.length], 0.5);
      ctx.fillRect(120, y, w - 240, bandH);
      idx += 1;
    }
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = border;
    ctx.fillRect(-70, -70, 140, 140);
    ctx.fillStyle = base;
    ctx.fillRect(-46, -46, 92, 92);
    ctx.fillStyle = accentA;
    ctx.fillRect(-22, -22, 44, 44);
    ctx.restore();
  } else if (style === 'geo') {
    const step = 108;
    let row = 0;
    for (let y = 150; y < h - 140; y += step * 0.72, row += 1) {
      let col = 0;
      for (let x = 140 + (row % 2 ? step / 2 : 0); x < w - 120; x += step, col += 1) {
        const c = (row + col) % 3;
        ctx.fillStyle = c === 0 ? border : c === 1 ? accentA : accentB;
        ctx.globalAlpha = 0.78;
        ctx.beginPath();
        ctx.moveTo(x, y - 34);
        ctx.lineTo(x + 44, y);
        ctx.lineTo(x, y + 34);
        ctx.lineTo(x - 44, y);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  } else if (style === 'retro') {
    const cx = w / 2;
    const cy = h - 150;
    const colors = [border, accentA, accentB, accentA, border];
    colors.forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(cx, cy, 300 - i * 52, Math.PI, 0);
      ctx.lineTo(cx + 300 - i * 52 - 52, cy);
      ctx.arc(cx, cy, 300 - (i + 1) * 52, 0, Math.PI, true);
      ctx.closePath();
      ctx.fill();
    });
    ctx.fillStyle = accentA;
    ctx.beginPath();
    ctx.arc(w * 0.24, h * 0.26, 52, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = border;
    ctx.lineWidth = 6;
    for (let i = 0; i < 3; i += 1) {
      ctx.beginPath();
      ctx.moveTo(w * 0.72, h * 0.2 + i * 34);
      ctx.lineTo(w * 0.86, h * 0.2 + i * 34);
      ctx.stroke();
    }
  } else if (style === 'terrazzo') {
    const palette = [border, accentA, accentB, base];
    for (let i = 0; i < 220; i += 1) {
      const x = 100 + rng() * (w - 200);
      const y = 100 + rng() * (h - 200);
      const s = 8 + rng() * 20;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rng() * Math.PI);
      ctx.fillStyle = rgba(palette[Math.floor(rng() * palette.length)], 0.55 + rng() * 0.35);
      ctx.beginPath();
      ctx.moveTo(-s, -s * 0.4);
      ctx.lineTo(s * 0.3, -s);
      ctx.lineTo(s, s * 0.2);
      ctx.lineTo(-s * 0.2, s);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  } else if (style === 'checker') {
    const size = 96;
    let row = 0;
    for (let y = 96; y < h - 96; y += size, row += 1) {
      let col = 0;
      for (let x = 96; x < w - 96; x += size, col += 1) {
        if ((row + col) % 2 === 0) {
          ctx.fillStyle = rgba(border, 0.18);
          ctx.fillRect(x, y, size, size);
        } else if ((row * col) % 3 === 0) {
          ctx.fillStyle = rgba(accentA, 0.28);
          ctx.fillRect(x + size * 0.28, y + size * 0.28, size * 0.44, size * 0.44);
        }
      }
    }
  }
}

export function makeRugTexture(options = {}) {
  const opts = typeof options === 'object' && options ? options : {};
  const style = opts.style || 'arch';
  const base = cssHex(opts.base, '#efe2cc');
  const border = cssHex(opts.border, '#b96a4f');
  const accentA = cssHex(opts.accentA, '#d8a64e');
  const accentB = cssHex(opts.accentB, '#8c9b7f');
  const fringe = cssHex(opts.fringe, '#d8c3a4');
  return makeCanvasTexture(1024, 896, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const rng = makeRng(41);
    ctx.strokeStyle = fringe;
    ctx.lineWidth = 4;
    for (let y = 62; y < h - 52; y += 11) {
      ctx.beginPath();
      ctx.moveTo(10, y);
      ctx.lineTo(34, y + (rng() - 0.5) * 5);
      ctx.moveTo(w - 10, y);
      ctx.lineTo(w - 34, y + (rng() - 0.5) * 5);
      ctx.stroke();
    }
    ctx.save();
    roundRectPath(ctx, 26, 22, w - 52, h - 44, 42);
    ctx.clip();
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 1600; i++) {
      ctx.fillStyle = `rgba(${rng() > 0.5 ? '255,248,234' : '140,112,82'},${0.025 + rng() * 0.04})`;
      ctx.fillRect(rng() * w, rng() * h, 2 + rng() * 5, 1 + rng() * 2);
    }
    if (style !== 'arch') {
      drawStyledRug(ctx, w, h, { style, base, border, accentA, accentB, rng });
      ctx.restore();
      return;
    }
    ctx.strokeStyle = border;
    ctx.lineWidth = 18;
    roundRectPath(ctx, 52, 48, w - 104, h - 96, 30);
    ctx.stroke();
    ctx.strokeStyle = accentA;
    ctx.lineWidth = 5;
    roundRectPath(ctx, 76, 72, w - 152, h - 144, 22);
    ctx.stroke();
    ctx.strokeStyle = rgba(accentB, 0.85);
    ctx.lineWidth = 3;
    roundRectPath(ctx, 90, 86, w - 180, h - 172, 16);
    ctx.stroke();
    const drawDiamond = (x, y, s, color) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = color;
      ctx.fillRect(-s / 2, -s / 2, s, s);
      ctx.restore();
    };
    for (let x = 120; x <= w - 120; x += 56) {
      drawDiamond(x, 109, 12, x % 112 === 8 ? accentB : border);
      drawDiamond(x, h - 109, 12, x % 112 === 8 ? accentA : accentB);
    }
    for (let y = 160; y <= h - 160; y += 56) {
      drawDiamond(109, y, 12, y % 112 === 48 ? accentA : border);
      drawDiamond(w - 109, y, 12, y % 112 === 48 ? accentB : border);
    }
    const cx = w / 2;
    const baseY = h - 210;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx - 150, baseY);
    ctx.lineTo(cx - 150, baseY - 170);
    ctx.arc(cx, baseY - 170, 150, Math.PI, 0);
    ctx.lineTo(cx + 150, baseY);
    ctx.closePath();
    ctx.fillStyle = border;
    ctx.fill();
    ctx.clip();
    ctx.fillStyle = '#f3e7d3';
    ctx.beginPath();
    ctx.moveTo(cx - 112, baseY);
    ctx.lineTo(cx - 112, baseY - 160);
    ctx.arc(cx, baseY - 160, 112, Math.PI, 0);
    ctx.lineTo(cx + 112, baseY);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = accentA;
    ctx.beginPath();
    ctx.arc(cx + 20, baseY - 178, 56, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = accentB;
    ctx.beginPath();
    ctx.moveTo(cx - 150, baseY);
    ctx.quadraticCurveTo(cx - 70, baseY - 110, cx + 4, baseY - 38);
    ctx.quadraticCurveTo(cx + 72, baseY - 94, cx + 150, baseY - 26);
    ctx.lineTo(cx + 150, baseY + 30);
    ctx.lineTo(cx - 150, baseY + 30);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = accentB;
    ctx.beginPath();
    ctx.moveTo(cx - 150, baseY + 14);
    ctx.quadraticCurveTo(cx - 40, baseY - 48, cx + 42, baseY + 2);
    ctx.quadraticCurveTo(cx + 96, baseY - 26, cx + 150, baseY + 6);
    ctx.lineTo(cx + 150, baseY + 40);
    ctx.lineTo(cx - 150, baseY + 40);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = border;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(cx - 190, baseY + 14);
    ctx.lineTo(cx + 190, baseY + 14);
    ctx.stroke();
    for (const sx of [cx - 280, cx + 280]) {
      ctx.strokeStyle = accentB;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(sx, baseY - 40);
      ctx.lineTo(sx, baseY - 150);
      ctx.stroke();
      for (let k = 0; k < 4; k++) {
        const ly = baseY - 64 - k * 24;
        const dir = k % 2 === 0 ? 1 : -1;
        ctx.fillStyle = k % 2 === 0 ? accentB : accentA;
        ctx.beginPath();
        ctx.ellipse(sx + dir * 17, ly, 17, 8, dir * -0.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    for (const [px, py] of [
      [cx - 280, baseY + 60],
      [cx + 280, baseY + 60],
      [cx, baseY - 330],
    ]) {
      ctx.strokeStyle = border;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(px - 10, py);
      ctx.lineTo(px + 10, py);
      ctx.moveTo(px, py - 10);
      ctx.lineTo(px, py + 10);
      ctx.stroke();
    }
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 2; j++) {
        ctx.fillStyle = rgba(border, 0.55);
        ctx.beginPath();
        ctx.arc(cx - 220 + i * 88, 150 + j * 26, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  });
}

/* --------------------------------------------------------------------------
   Fabrics & small patterns
   -------------------------------------------------------------------------- */

export function makeCurtainTexture(options = {}) {
  const opts = typeof options === 'object' && options ? options : { color: options };
  const color = cssHex(opts.color, '#f1e6d5');
  const pattern = opts.pattern || 'linen';
  return makeCanvasTexture(
    256,
    256,
    (ctx, w, h) => {
      const rng = makeRng(7);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, w, h);
      if (pattern === 'stripe') {
        for (let x = 0; x < w; x += 64) {
          ctx.fillStyle = 'rgba(255,255,255,0.12)';
          ctx.fillRect(x, 0, 20, h);
          ctx.fillStyle = 'rgba(40,30,20,0.05)';
          ctx.fillRect(x + 20, 0, 4, h);
        }
      } else if (pattern === 'dot') {
        for (let y = 12; y < h; y += 28) {
          for (let x = (Math.floor(y / 28) % 2 ? 12 : 0); x < w; x += 28) {
            ctx.fillStyle = 'rgba(255,255,255,0.18)';
            ctx.beginPath();
            ctx.arc(x + 6, y, 2.4, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      for (let x = 0; x < w; x += 5) {
        ctx.fillStyle = `rgba(${x % 10 === 0 ? '255,255,255' : '60,45,30'},${0.045 + rng() * 0.035})`;
        ctx.fillRect(x, 0, 1.5, h);
      }
      for (let y = 0; y < h; y += 7) {
        ctx.fillStyle = `rgba(60,45,30,${0.02 + rng() * 0.03})`;
        ctx.fillRect(0, y, w, 1.2);
      }
      for (let i = 0; i < 130; i++) {
        ctx.fillStyle = `rgba(255,255,255,${0.04 + rng() * 0.05})`;
        ctx.fillRect(rng() * w, rng() * h, 6 + rng() * 16, 1);
      }
    },
    { repeat: [2.4, 5], anisotropy: 2 },
  );
}

export function makeRattanTexture(options = {}) {
  const opts = typeof options === 'object' && options ? options : { color: options };
  const color = cssHex(opts.color, '#d7b98d');
  return makeCanvasTexture(
    256,
    256,
    (ctx, w, h) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, w, h);
      for (let i = -h; i < w + h; i += 22) {
        ctx.strokeStyle = 'rgba(122,84,49,0.52)';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i + h, h);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255,240,214,0.5)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(i + 5, 0);
        ctx.lineTo(i + h + 5, h);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(122,84,49,0.46)';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(i + h, 0);
        ctx.lineTo(i, h);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255,240,214,0.4)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(i + h - 5, 0);
        ctx.lineTo(i - 5, h);
        ctx.stroke();
      }
    },
    { repeat: [3, 2], anisotropy: 2 },
  );
}

export function makeVinylTexture() {
  return makeCanvasTexture(512, 512, (ctx, w, h) => {
    const cx = w / 2;
    const cy = h / 2;
    ctx.fillStyle = '#1b1817';
    ctx.fillRect(0, 0, w, h);
    const sheen = ctx.createLinearGradient(0, 0, w, h);
    sheen.addColorStop(0, 'rgba(255,255,255,0.12)');
    sheen.addColorStop(0.28, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.62, 'rgba(255,255,255,0.06)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, w, h);
    for (let r = 92; r <= 248; r += 7) {
      ctx.strokeStyle = `rgba(255,255,255,${0.035 + ((r * 13) % 7) * 0.008})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = '#c9785b';
    ctx.beginPath();
    ctx.arc(cx, cy, 88, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#f3e4ce';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(cx, cy, 78, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(243,228,206,0.6)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 68, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#fbf2e3';
    ctx.textAlign = 'center';
    ctx.font = '600 40px Georgia, "Times New Roman", serif';
    ctx.fillText('MUSE', cx, cy - 8);
    ctx.font = '600 15px "Segoe UI", Arial, sans-serif';
    ctx.fillText('SIDE A · 33⅓', cx, cy + 22);
    ctx.fillStyle = '#2a221e';
    ctx.beginPath();
    ctx.arc(cx, cy, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#e8c98d';
    ctx.beginPath();
    ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
    ctx.fill();
  });
}

/* --------------------------------------------------------------------------
   Monitor screen (Muse OS dashboard)
   -------------------------------------------------------------------------- */

export function makeScreenTexture(studioName = 'Muse 10') {
  return makeCanvasTexture(1024, 576, (ctx, w, h) => {
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#26202f');
    bg.addColorStop(0.55, '#332734');
    bg.addColorStop(1, '#4a2f34');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    const glow = ctx.createRadialGradient(w * 0.72, h * 0.2, 10, w * 0.72, h * 0.2, 380);
    glow.addColorStop(0, 'rgba(235,155,96,0.32)');
    glow.addColorStop(1, 'rgba(235,155,96,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(255,248,236,0.055)';
    ctx.fillRect(0, 0, 118, h);
    ctx.fillStyle = '#f4e7d4';
    ctx.font = '700 34px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'left';
    ctx.fillText('M', 34, 56);
    ctx.fillStyle = '#dba45a';
    ctx.beginPath();
    ctx.arc(72, 40, 6, 0, Math.PI * 2);
    ctx.fill();
    [130, 192, 254, 316, 392].forEach((y, i) => {
      if (i === 0) {
        roundRectPath(ctx, 22, y - 22, 74, 44, 16);
        ctx.fillStyle = 'rgba(224,164,100,0.22)';
        ctx.fill();
      }
      ctx.fillStyle = i === 0 ? '#f6d9b2' : 'rgba(246,231,212,0.44)';
      roundRectPath(ctx, 38, y - 9, 42, 18, 8);
      ctx.fill();
    });
    ctx.fillStyle = 'rgba(246,231,212,0.35)';
    ctx.beginPath();
    ctx.arc(60, h - 46, 17, 0, Math.PI * 2);
    ctx.fill();
    roundRectPath(ctx, 158, 40, 286, 42, 21);
    ctx.fillStyle = 'rgba(255,244,228,0.1)';
    ctx.fill();
    ctx.fillStyle = '#e8c18d';
    ctx.beginPath();
    ctx.arc(180, 61, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f2e4d2';
    ctx.font = '600 21px "Segoe UI", "Microsoft YaHei", Arial, sans-serif';
    ctx.fillText(uiT('正在创作 · ', 'Creating · ') + studioName, 196, 68);
    ctx.fillStyle = '#fbf1e2';
    ctx.font = '600 62px Georgia, "Times New Roman", serif';
    ctx.fillText('Make something', 156, 172);
    ctx.fillStyle = '#e6b87d';
    ctx.fillText('lovely.', 156, 242);
    ctx.fillStyle = 'rgba(248,236,220,0.62)';
    ctx.font = '500 23px "Segoe UI", "Microsoft YaHei", Arial, sans-serif';
    ctx.fillText(uiT('Afternoon Light · 灵感整理中', 'Afternoon Light · Organizing ideas'), 160, 288);
    roundRectPath(ctx, 156, 328, 520, 176, 26);
    ctx.fillStyle = 'rgba(255,246,232,0.075)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,246,232,0.1)';
    ctx.lineWidth = 2;
    ctx.stroke();
    const bars = [22, 44, 68, 38, 84, 58, 104, 72, 46, 90, 118, 66, 42, 78, 96, 54, 30, 64, 86, 48, 70, 36, 56, 26, 42];
    bars.forEach((bh, i) => {
      const x = 186 + i * 18.6;
      const g = ctx.createLinearGradient(0, 404 - bh / 2, 0, 404 + bh / 2);
      g.addColorStop(0, '#f0c07e');
      g.addColorStop(1, '#d1785d');
      ctx.fillStyle = g;
      roundRectPath(ctx, x, 404 - bh / 2, 8, bh, 4);
      ctx.fill();
    });
    ctx.fillStyle = 'rgba(248,236,220,0.5)';
    ctx.font = '500 17px "Segoe UI", Arial, sans-serif';
    ctx.fillText('00:42', 186, 482);
    ctx.fillText('03:18', 610, 482);
    roundRectPath(ctx, 712, 90, 250, 320, 28);
    ctx.fillStyle = 'rgba(255,246,232,0.085)';
    ctx.fill();
    ctx.save();
    roundRectPath(ctx, 730, 108, 214, 190, 20);
    ctx.clip();
    ctx.fillStyle = '#d9b086';
    ctx.fillRect(730, 108, 214, 190);
    ctx.fillStyle = '#c57558';
    ctx.beginPath();
    ctx.arc(838, 206, 70, Math.PI, 0);
    ctx.lineTo(908, 300);
    ctx.lineTo(768, 300);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#f3e5d0';
    ctx.beginPath();
    ctx.arc(838, 214, 42, Math.PI, 0);
    ctx.lineTo(880, 300);
    ctx.lineTo(796, 300);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#dba44f';
    ctx.beginPath();
    ctx.arc(838, 222, 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#7f9173';
    ctx.beginPath();
    ctx.ellipse(790, 296, 86, 34, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#fbf1e2';
    ctx.font = '600 25px Georgia, "Times New Roman", serif';
    ctx.fillText('Afternoon Light', 732, 342);
    ctx.fillStyle = 'rgba(248,236,220,0.58)';
    ctx.font = '500 18px "Segoe UI", "Microsoft YaHei", Arial, sans-serif';
    ctx.fillText(studioName + uiT(' · 小拾歌单', " · Xiaoshi's Playlist"), 732, 372);
    ctx.fillStyle = 'rgba(248,236,220,0.16)';
    roundRectPath(ctx, 732, 388, 208, 5, 3);
    ctx.fill();
    ctx.fillStyle = '#e8b77d';
    roundRectPath(ctx, 732, 388, 84, 5, 3);
    ctx.fill();
    [
      uiT('整理今日灵感', "Sort today's ideas"),
      uiT('回复合作邮件', 'Reply to collaboration emails'),
      uiT('排版本周内容', "Plan this week's content"),
    ].forEach((t, i) => {
      const x = 156 + i * 276;
      roundRectPath(ctx, x, 524, 252, 32, 12);
      ctx.fillStyle = 'rgba(255,246,232,0.06)';
      ctx.fill();
      ctx.fillStyle = i === 0 ? '#e8b77d' : 'rgba(248,236,220,0.45)';
      ctx.beginPath();
      ctx.arc(x + 22, 540, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(248,236,220,0.74)';
      ctx.font = '500 17px "Segoe UI", "Microsoft YaHei", Arial, sans-serif';
      ctx.fillText(t, x + 38, 546);
    });
  });
}

export function makeBlobTexture() {
  return makeCanvasTexture(128, 128, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(35,22,10,0.62)');
    g.addColorStop(0.45, 'rgba(35,22,10,0.34)');
    g.addColorStop(1, 'rgba(35,22,10,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
}

/* --------------------------------------------------------------------------
   Wall art
   -------------------------------------------------------------------------- */

function paperBase(ctx, w, h, color = '#f2e6d4', seed = 3) {
  const rng = makeRng(seed);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 260; i++) {
    ctx.fillStyle = `rgba(${rng() > 0.5 ? '255,250,240' : '120,95,68'},${0.02 + rng() * 0.035})`;
    ctx.fillRect(rng() * w, rng() * h, 2 + rng() * 12, 1 + rng() * 2);
  }
}

function drawArtSunrise(ctx, w, h) {
  paperBase(ctx, w, h, '#f2e5d1', 11);
  const cx = w / 2;
  const archW = w * 0.56;
  const archTop = h * 0.16;
  const archBase = h * 0.84;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(cx - archW / 2, archBase);
  ctx.lineTo(cx - archW / 2, archTop + archW / 2);
  ctx.arc(cx, archTop + archW / 2, archW / 2, Math.PI, 0);
  ctx.lineTo(cx + archW / 2, archBase);
  ctx.closePath();
  ctx.fillStyle = '#c67b5e';
  ctx.fill();
  ctx.clip();
  ctx.fillStyle = '#e1ac55';
  ctx.beginPath();
  ctx.arc(cx + w * 0.03, h * 0.48, w * 0.155, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(248,232,206,0.36)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx + w * 0.03, h * 0.48, w * 0.215, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#899b7e';
  ctx.beginPath();
  ctx.moveTo(cx - archW / 2, archBase);
  ctx.quadraticCurveTo(cx - w * 0.15, h * 0.58, cx + w * 0.02, h * 0.68);
  ctx.quadraticCurveTo(cx + w * 0.18, h * 0.56, cx + archW / 2, h * 0.68);
  ctx.lineTo(cx + archW / 2, archBase);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#6b7f68';
  ctx.beginPath();
  ctx.moveTo(cx - archW / 2, archBase);
  ctx.quadraticCurveTo(cx - w * 0.1, h * 0.7, cx + w * 0.06, h * 0.78);
  ctx.quadraticCurveTo(cx + w * 0.2, h * 0.7, cx + archW / 2, h * 0.8);
  ctx.lineTo(cx + archW / 2, archBase);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = '#b27a52';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(w * 0.16, h * 0.1);
  ctx.lineTo(w * 0.28, h * 0.1);
  ctx.stroke();
  ctx.fillStyle = '#8b7869';
  ctx.font = '500 18px Georgia, serif';
  ctx.textAlign = 'left';
  ctx.fillText('No. 10 — slow morning', w * 0.16, h * 0.945);
}

function drawArtBotanical(ctx, w, h) {
  paperBase(ctx, w, h, '#f3eadc', 17);
  ctx.save();
  ctx.translate(w * 0.5, h * 0.9);
  const stem = (tilt, len, color, leaves, seed) => {
    const rng = makeRng(seed);
    ctx.strokeStyle = color;
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(tilt * 0.3, -len * 0.35, tilt * 0.8, -len * 0.7, tilt, -len);
    ctx.stroke();
    for (let i = 0; i < leaves; i++) {
      const t = 0.25 + (i / leaves) * 0.7;
      const x = tilt * (0.3 * t + 0.7 * t * t);
      const y = -len * t;
      const side = i % 2 === 0 ? 1 : -1;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(side * (0.75 + rng() * 0.3));
      ctx.fillStyle = i % 3 === 0 ? '#9aa985' : '#7d9073';
      ctx.beginPath();
      ctx.ellipse(side * 26, 0, 34, 13, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  };
  stem(-42, h * 0.58, '#7c8a5e', 6, 3);
  stem(58, h * 0.66, '#687b5e', 7, 5);
  stem(10, h * 0.72, '#8b9a70', 7, 9);
  ctx.fillStyle = '#c67b5e';
  ctx.beginPath();
  ctx.moveTo(-64, 12);
  ctx.quadraticCurveTo(-82, 86, -48, 98);
  ctx.lineTo(48, 98);
  ctx.quadraticCurveTo(82, 86, 64, 12);
  ctx.quadraticCurveTo(0, 28, -64, 12);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,244,228,0.22)';
  ctx.beginPath();
  ctx.ellipse(-22, 62, 9, 26, 0.15, 0, Math.PI * 2);
  ctx.fill();
  const rng = makeRng(21);
  for (let i = 0; i < 9; i++) {
    ctx.fillStyle = i % 2 ? '#d8a64e' : '#b95f45';
    ctx.beginPath();
    ctx.arc(-110 + rng() * 220, -h * 0.46 - rng() * 90, 6 + rng() * 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  ctx.fillStyle = '#8b7869';
  ctx.font = '500 17px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('grow gently', w / 2, h * 0.955);
}

function drawArtBalance(ctx, w, h) {
  paperBase(ctx, w, h, '#f2e6d4', 29);
  ctx.fillStyle = '#d9a750';
  ctx.beginPath();
  ctx.arc(w * 0.36, h * 0.3, w * 0.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#c2785c';
  ctx.beginPath();
  ctx.moveTo(w * 0.52, h * 0.68);
  ctx.lineTo(w * 0.52, h * 0.48);
  ctx.arc(w * 0.68, h * 0.48, w * 0.16, Math.PI, 0);
  ctx.lineTo(w * 0.84, h * 0.68);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#f2e6d4';
  ctx.beginPath();
  ctx.moveTo(w * 0.58, h * 0.68);
  ctx.lineTo(w * 0.58, h * 0.52);
  ctx.arc(w * 0.68, h * 0.52, w * 0.1, Math.PI, 0);
  ctx.lineTo(w * 0.78, h * 0.68);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#8c9b7f';
  ctx.fillRect(w * 0.16, h * 0.64, w * 0.32, h * 0.2);
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 2; j++) {
      ctx.fillStyle = (i + j) % 2 ? '#3a302a' : '#f2e6d4';
      ctx.fillRect(w * 0.58 + i * 18, h * 0.74 + j * 18, 18, 18);
    }
  }
  ctx.strokeStyle = '#3a302a';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(w * 0.14, h * 0.14);
  ctx.lineTo(w * 0.14, h * 0.9);
  ctx.moveTo(w * 0.86, h * 0.1);
  ctx.lineTo(w * 0.86, h * 0.9);
  ctx.stroke();
  ctx.strokeStyle = '#b95f45';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(w * 0.2, h * 0.56);
  ctx.bezierCurveTo(w * 0.28, h * 0.5, w * 0.34, h * 0.62, w * 0.42, h * 0.56);
  ctx.stroke();
}

function drawArtMoon(ctx, w, h) {
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#232b45');
  bg.addColorStop(0.62, '#35405f');
  bg.addColorStop(1, '#5c4d5f');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  const rng = makeRng(53);
  for (let i = 0; i < 70; i++) {
    ctx.fillStyle = `rgba(255,238,200,${0.25 + rng() * 0.6})`;
    ctx.beginPath();
    ctx.arc(rng() * w, rng() * h * 0.6, 0.8 + rng() * 1.8, 0, Math.PI * 2);
    ctx.fill();
  }
  const g = ctx.createRadialGradient(w * 0.62, h * 0.26, 6, w * 0.62, h * 0.26, w * 0.36);
  g.addColorStop(0, 'rgba(255,224,164,0.45)');
  g.addColorStop(1, 'rgba(255,224,164,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.beginPath();
  ctx.arc(w * 0.62, h * 0.26, w * 0.15, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = '#f6e3ba';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#2a3350';
  ctx.beginPath();
  ctx.arc(w * 0.69, h * 0.225, w * 0.15, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = '#334458';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.8);
  ctx.quadraticCurveTo(w * 0.28, h * 0.64, w * 0.52, h * 0.78);
  ctx.quadraticCurveTo(w * 0.78, h * 0.66, w, h * 0.8);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#243247';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.9);
  ctx.quadraticCurveTo(w * 0.34, h * 0.76, w * 0.64, h * 0.88);
  ctx.quadraticCurveTo(w * 0.84, h * 0.82, w, h * 0.88);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();
  const hx = w * 0.34;
  const hy = h * 0.78;
  ctx.fillStyle = '#d7b68d';
  ctx.fillRect(hx, hy, 56, 42);
  ctx.fillStyle = '#b95f45';
  ctx.beginPath();
  ctx.moveTo(hx - 10, hy);
  ctx.lineTo(hx + 28, hy - 28);
  ctx.lineTo(hx + 66, hy);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#ffd58b';
  ctx.fillRect(hx + 21, hy + 12, 14, 18);
  ctx.fillStyle = '#1e2839';
  ctx.beginPath();
  ctx.ellipse(w * 0.67, h * 0.84, 26, 32, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(w * 0.67, h * 0.77, 24, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(w * 0.65, h * 0.745);
  ctx.lineTo(w * 0.66, h * 0.69);
  ctx.lineTo(w * 0.68, h * 0.745);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#f6e3ba';
  ctx.beginPath();
  ctx.arc(w * 0.672, h * 0.682, 5, 0, Math.PI * 2);
  ctx.fill();
}

function drawArtWaves(ctx, w, h) {
  paperBase(ctx, w, h, '#f2e7d6', 61);
  const colors = ['#c2785c', '#d9a750', '#8c9b7f', '#3a302a', '#e6c9b0'];
  for (let i = 0; i < 6; i++) {
    ctx.strokeStyle = colors[i % colors.length];
    ctx.lineWidth = i === 3 ? 14 : 24;
    ctx.lineCap = 'round';
    ctx.beginPath();
    const y = h * 0.2 + i * h * 0.105;
    ctx.moveTo(w * 0.16, y);
    ctx.bezierCurveTo(w * 0.34, y - 42, w * 0.48, y + 42, w * 0.66, y - 4);
    ctx.bezierCurveTo(w * 0.78, y - 34, w * 0.84, y + 12, w * 0.88, y - 8);
    ctx.stroke();
  }
  ctx.fillStyle = '#3a302a';
  ctx.beginPath();
  ctx.arc(w * 0.26, h * 0.84, 20, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#8b7869';
  ctx.font = '500 17px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('breathe in, breathe out', w / 2, h * 0.955);
}

function drawArtArches(ctx, w, h) {
  paperBase(ctx, w, h, '#f2e7d6', 71);
  const cx = w / 2;
  const baseY = h * 0.84;
  const bands = [
    ['#c2785c', 0.42],
    ['#f3e7d3', 0.34],
    ['#d8a64e', 0.26],
    ['#8c9b7f', 0.18],
    ['#3a302a', 0.1],
  ];
  bands.forEach(([color, radius]) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cx - w * radius, baseY);
    ctx.lineTo(cx - w * radius, baseY - h * radius * 0.9);
    ctx.arc(cx, baseY - h * radius * 0.9, w * radius, Math.PI, 0);
    ctx.lineTo(cx + w * radius, baseY);
    ctx.closePath();
    ctx.fill();
  });
  ctx.strokeStyle = '#b27a52';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(w * 0.16, h * 0.12);
  ctx.lineTo(w * 0.3, h * 0.12);
  ctx.stroke();
  ctx.fillStyle = '#8b7869';
  ctx.font = '500 17px Georgia, serif';
  ctx.textAlign = 'left';
  ctx.fillText('stillness in layers', w * 0.16, h * 0.955);
}

function drawArtBlocks(ctx, w, h) {
  paperBase(ctx, w, h, '#f1e7d7', 83);
  ctx.fillStyle = '#c2785c';
  ctx.fillRect(w * 0.14, h * 0.16, w * 0.34, h * 0.28);
  ctx.fillStyle = '#d9a750';
  ctx.beginPath();
  ctx.arc(w * 0.68, h * 0.3, w * 0.16, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#8c9b7f';
  ctx.fillRect(w * 0.5, h * 0.5, w * 0.36, h * 0.32);
  ctx.fillStyle = '#3a302a';
  ctx.beginPath();
  ctx.moveTo(w * 0.16, h * 0.86);
  ctx.lineTo(w * 0.16, h * 0.54);
  ctx.arc(w * 0.3, h * 0.54, w * 0.14, Math.PI, 0);
  ctx.lineTo(w * 0.44, h * 0.86);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#3a302a';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(w * 0.16, h * 0.9);
  ctx.lineTo(w * 0.84, h * 0.9);
  ctx.stroke();
  ctx.fillStyle = '#8b7869';
  ctx.font = '500 17px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('form follows joy', w / 2, h * 0.955);
}

function drawArtTerrazzo(ctx, w, h) {
  paperBase(ctx, w, h, '#f4ebde', 97);
  const rng = makeRng(113);
  const colors = ['#c2785c', '#d9a750', '#8c9b7f', '#3a302a', '#e6c9b0', '#6f7d9b'];
  for (let i = 0; i < 150; i += 1) {
    const x = w * 0.08 + rng() * w * 0.84;
    const y = h * 0.08 + rng() * h * 0.78;
    const s = 7 + rng() * 22;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rng() * Math.PI);
    ctx.fillStyle = colors[Math.floor(rng() * colors.length)];
    ctx.globalAlpha = 0.55 + rng() * 0.4;
    ctx.beginPath();
    ctx.moveTo(-s, -s * 0.4);
    ctx.lineTo(s * 0.3, -s);
    ctx.lineTo(s, s * 0.2);
    ctx.lineTo(-s * 0.2, s);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#8b7869';
  ctx.font = '500 17px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('little pieces, whole', w / 2, h * 0.955);
}

function drawArtInk(ctx, w, h) {
  paperBase(ctx, w, h, '#f5efe2', 127);
  ctx.save();
  ctx.translate(w * 0.52, h * 0.42);
  ctx.strokeStyle = '#2f2a26';
  ctx.lineWidth = 22;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, 0, w * 0.2, -0.4, Math.PI * 1.55);
  ctx.stroke();
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(-w * 0.28, h * 0.18);
  ctx.bezierCurveTo(-w * 0.1, h * 0.06, w * 0.1, h * 0.28, w * 0.3, h * 0.14);
  ctx.stroke();
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(-w * 0.2, h * 0.27);
  ctx.bezierCurveTo(-w * 0.04, h * 0.2, w * 0.12, h * 0.34, w * 0.22, h * 0.26);
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = '#b95f45';
  ctx.fillRect(w * 0.72, h * 0.74, w * 0.09, w * 0.09);
  ctx.fillStyle = '#f5efe2';
  ctx.font = '600 22px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('墨', w * 0.765, h * 0.74 + w * 0.062);
  ctx.fillStyle = '#8b7869';
  ctx.font = '500 16px Georgia, serif';
  ctx.textAlign = 'left';
  ctx.fillText('less, but slower', w * 0.12, h * 0.92);
}

export function makeArtTexture(kind) {
  return makeCanvasTexture(512, 640, (ctx, w, h) => {
    if (kind === 'sunrise') drawArtSunrise(ctx, w, h);
    else if (kind === 'botanical') drawArtBotanical(ctx, w, h);
    else if (kind === 'balance') drawArtBalance(ctx, w, h);
    else if (kind === 'moon') drawArtMoon(ctx, w, h);
    else if (kind === 'arches') drawArtArches(ctx, w, h);
    else if (kind === 'blocks') drawArtBlocks(ctx, w, h);
    else if (kind === 'terrazzo') drawArtTerrazzo(ctx, w, h);
    else if (kind === 'ink') drawArtInk(ctx, w, h);
    else drawArtWaves(ctx, w, h);
  });
}

/* --------------------------------------------------------------------------
   Window view: day/night x sunny/cloudy/rain/snow
   -------------------------------------------------------------------------- */

export function drawSkyTexture(ctx, w, h, weather = 'sunny', night = false) {
  const overcast = weather === 'cloudy' || weather === 'rain' || weather === 'snow';
  const rng = makeRng(97 + (night ? 10 : 0) + weather.length);
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  if (night) {
    if (weather === 'snow') {
      sky.addColorStop(0, '#1c2740');
      sky.addColorStop(0.55, '#35425e');
      sky.addColorStop(1, '#6c7188');
    } else if (weather === 'rain') {
      sky.addColorStop(0, '#141c2d');
      sky.addColorStop(0.55, '#273348');
      sky.addColorStop(1, '#49536a');
    } else {
      sky.addColorStop(0, '#0f1830');
      sky.addColorStop(0.48, '#223256');
      sky.addColorStop(0.8, '#594d68');
      sky.addColorStop(1, '#8a6370');
    }
  } else if (weather === 'sunny') {
    sky.addColorStop(0, '#7fb9df');
    sky.addColorStop(0.42, '#b6d8ea');
    sky.addColorStop(0.72, '#f4e2c8');
    sky.addColorStop(1, '#ffd9b0');
  } else if (weather === 'cloudy') {
    sky.addColorStop(0, '#93a9bc');
    sky.addColorStop(0.5, '#c2ccd2');
    sky.addColorStop(1, '#efe0cd');
  } else if (weather === 'rain') {
    sky.addColorStop(0, '#5e7287');
    sky.addColorStop(0.5, '#8d9ca8');
    sky.addColorStop(1, '#c6c4bd');
  } else {
    sky.addColorStop(0, '#a7b8c9');
    sky.addColorStop(0.5, '#d3dbe0');
    sky.addColorStop(1, '#f1e8dc');
  }
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  if (night) {
    const starCount = overcast ? 24 : 120;
    for (let i = 0; i < starCount; i++) {
      ctx.fillStyle = `rgba(255,240,208,${(overcast ? 0.25 : 0.45) + rng() * 0.5})`;
      ctx.beginPath();
      ctx.arc(rng() * w, rng() * h * 0.62, 0.7 + rng() * 1.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const sunX = w * 0.66;
  const sunY = h * 0.27;
  if (night) {
    if (!overcast || weather === 'cloudy') {
      const glow = ctx.createRadialGradient(sunX, sunY, 6, sunX, sunY, w * 0.26);
      glow.addColorStop(0, 'rgba(255,236,190,0.44)');
      glow.addColorStop(1, 'rgba(255,236,190,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#f7e7c1';
      ctx.beginPath();
      ctx.arc(sunX, sunY, w * 0.045, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(196,178,146,0.5)';
      for (const [dx, dy, r] of [
        [-0.016, -0.012, 0.012],
        [0.018, 0.008, 0.009],
        [-0.004, 0.024, 0.007],
      ]) {
        ctx.beginPath();
        ctx.arc(sunX + dx * w, sunY + dy * h, r * w, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (weather === 'sunny' || weather === 'cloudy') {
    const sx = weather === 'sunny' ? sunX : sunX - w * 0.07;
    const sy = weather === 'sunny' ? sunY : sunY + h * 0.02;
    const glow = ctx.createRadialGradient(sx, sy, 8, sx, sy, w * 0.3);
    glow.addColorStop(0, weather === 'sunny' ? 'rgba(255,238,196,0.8)' : 'rgba(255,238,210,0.42)');
    glow.addColorStop(0.35, 'rgba(255,226,172,0.28)');
    glow.addColorStop(1, 'rgba(255,226,172,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = weather === 'sunny' ? '#fff1c9' : '#f7ebd4';
    ctx.beginPath();
    ctx.arc(sx, sy, w * 0.052, 0, Math.PI * 2);
    ctx.fill();
  }

  const cloud = (cx, cy, s, color, alpha) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    const puffs = [
      [0, 0, 1],
      [-0.9, 0.18, 0.72],
      [0.95, 0.2, 0.78],
      [-0.38, -0.32, 0.66],
      [0.42, -0.28, 0.7],
      [1.5, 0.32, 0.48],
      [-1.5, 0.34, 0.46],
    ];
    for (const [dx, dy, r] of puffs) {
      const g = ctx.createRadialGradient(cx + dx * s, cy + dy * s, s * 0.1, cx + dx * s, cy + dy * s, s * r);
      g.addColorStop(0, color);
      g.addColorStop(0.72, color);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx + dx * s, cy + dy * s, s * r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  if (night) {
    if (overcast) {
      cloud(w * 0.3, h * 0.24, w * 0.17, 'rgba(84,96,118,0.85)', 0.85);
      cloud(w * 0.72, h * 0.34, w * 0.2, 'rgba(70,82,105,0.85)', 0.8);
      cloud(w * 0.52, h * 0.14, w * 0.14, 'rgba(96,106,128,0.8)', 0.7);
    } else {
      cloud(w * 0.24, h * 0.3, w * 0.12, 'rgba(165,172,196,0.6)', 0.55);
      cloud(w * 0.82, h * 0.18, w * 0.1, 'rgba(180,180,200,0.55)', 0.5);
    }
  } else if (weather === 'sunny') {
    cloud(w * 0.2, h * 0.22, w * 0.11, 'rgba(255,252,246,0.94)', 0.86);
    cloud(w * 0.86, h * 0.4, w * 0.12, 'rgba(255,250,242,0.9)', 0.74);
    cloud(w * 0.52, h * 0.13, w * 0.08, 'rgba(255,252,246,0.88)', 0.6);
  } else if (weather === 'cloudy') {
    cloud(w * 0.22, h * 0.24, w * 0.18, 'rgba(244,244,240,0.94)', 0.9);
    cloud(w * 0.68, h * 0.3, w * 0.22, 'rgba(232,234,234,0.95)', 0.92);
    cloud(w * 0.46, h * 0.12, w * 0.15, 'rgba(246,246,242,0.9)', 0.8);
    cloud(w * 0.92, h * 0.5, w * 0.14, 'rgba(224,228,230,0.9)', 0.76);
  } else if (weather === 'rain') {
    cloud(w * 0.26, h * 0.2, w * 0.2, 'rgba(96,110,126,0.96)', 0.92);
    cloud(w * 0.68, h * 0.24, w * 0.24, 'rgba(84,98,114,0.96)', 0.94);
    cloud(w * 0.48, h * 0.1, w * 0.18, 'rgba(108,120,136,0.95)', 0.86);
    cloud(w * 0.95, h * 0.38, w * 0.16, 'rgba(92,105,120,0.92)', 0.8);
  } else {
    cloud(w * 0.26, h * 0.2, w * 0.2, 'rgba(235,238,242,0.95)', 0.92);
    cloud(w * 0.68, h * 0.25, w * 0.24, 'rgba(222,228,236,0.95)', 0.94);
    cloud(w * 0.48, h * 0.11, w * 0.18, 'rgba(242,243,244,0.9)', 0.86);
  }

  const horizon = h * 0.64;
  const hillLayers = night
    ? ['#27344d', '#1f2b41', '#182236']
    : weather === 'rain'
      ? ['#7e8f98', '#647781', '#4f626d']
      : weather === 'snow'
        ? ['#c7d2db', '#aebdca', '#95a7b7']
        : weather === 'cloudy'
          ? ['#a9b8b6', '#8fa39f', '#738b87']
          : ['#a9c2b4', '#86a596', '#66867a'];
  for (let l = 0; l < 3; l++) {
    ctx.fillStyle = hillLayers[l];
    ctx.beginPath();
    const base = horizon + l * h * 0.075;
    ctx.moveTo(0, base + 50);
    const peaks = 4 + l;
    for (let i = 0; i <= peaks; i++) {
      const x = (i / peaks) * w;
      const y = base - Math.sin(i * 1.7 + l * 1.3) * 26 - (i % 2 === 0 ? 34 : 6) - l * 8;
      if (i === 0) ctx.lineTo(x, y);
      else {
        const px = ((i - 0.5) / peaks) * w;
        ctx.quadraticCurveTo(px, base - 40 - l * 6, x, y);
      }
    }
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fill();
  }

  const townY = horizon + h * 0.095;
  const windowGlow = night
    ? '#ffd88e'
    : weather === 'rain' || weather === 'snow' || weather === 'cloudy'
      ? '#f4e6c8'
      : '#f6e8cc';
  const houses = [
    [w * 0.13, townY + 30, 78, 58, '#e9d7be', '#b9694f'],
    [w * 0.22, townY + 44, 56, 46, '#dbc6a9', '#8d6a55'],
    [w * 0.3, townY + 26, 96, 70, '#f0e0c8', '#b16a4e'],
    [w * 0.43, townY + 40, 64, 52, '#e3cfb4', '#9d765c'],
    [w * 0.52, townY + 20, 86, 62, '#ead9c0', '#b7654d'],
    [w * 0.62, townY + 46, 58, 46, '#dfcbb0', '#8c6a55'],
    [w * 0.74, townY + 28, 92, 66, '#eeddc4', '#b86a4f'],
    [w * 0.86, townY + 40, 70, 54, '#e5d2b7', '#9b735a'],
  ];
  for (const [x, y, hw, hh, wall, roof] of houses) {
    ctx.fillStyle = wall;
    ctx.fillRect(x, y - hh, hw, hh);
    ctx.fillStyle = roof;
    ctx.beginPath();
    ctx.moveTo(x - 8, y - hh);
    ctx.lineTo(x + hw * 0.5, y - hh - hw * 0.38);
    ctx.lineTo(x + hw + 8, y - hh);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = windowGlow;
    const cols = hw > 76 ? 3 : 2;
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < 2; r++) {
        if ((c + r + Math.round(x)) % 3 === 0) continue;
        ctx.fillRect(x + 12 + c * (hw / cols), y - hh + 12 + r * (hh * 0.42), 10, 12);
      }
    }
  }
  const trees = [0.08, 0.19, 0.27, 0.38, 0.48, 0.58, 0.69, 0.8, 0.92];
  for (const t of trees) {
    const x = w * t + (rng() - 0.5) * 24;
    const y = townY + 60 + rng() * 26;
    ctx.fillStyle = night ? '#1c2c2c' : weather === 'snow' ? '#7e919d' : '#4f6c5e';
    ctx.fillRect(x - 3, y - 34, 6, 34);
    ctx.beginPath();
    ctx.arc(x, y - 44, 18 + rng() * 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x - 12, y - 34, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x + 13, y - 32, 11, 0, Math.PI * 2);
    ctx.fill();
    if (weather === 'snow' && !night) {
      ctx.fillStyle = 'rgba(255,255,255,0.72)';
      ctx.beginPath();
      ctx.ellipse(x, y - 55, 14, 6, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.fillStyle = night
    ? '#101a26'
    : weather === 'snow'
      ? '#eef3f7'
      : weather === 'rain'
        ? '#4b5f58'
        : '#57735d';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.9);
  ctx.quadraticCurveTo(w * 0.3, h * 0.86, w * 0.58, h * 0.91);
  ctx.quadraticCurveTo(w * 0.82, h * 0.94, w, h * 0.89);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();

  if (weather === 'rain') {
    ctx.strokeStyle = night ? 'rgba(180,200,225,0.34)' : 'rgba(236,244,250,0.46)';
    ctx.lineWidth = 2.2;
    for (let i = 0; i < 150; i++) {
      const x = rng() * w;
      const y = rng() * h * 0.95;
      const len = 22 + rng() * 34;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - len * 0.28, y + len);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(214,228,236,0.25)';
    for (let i = 0; i < 7; i++) {
      ctx.beginPath();
      ctx.ellipse(
        w * (0.12 + rng() * 0.78),
        h * (0.9 + rng() * 0.06),
        26 + rng() * 26,
        5 + rng() * 4,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
  }
  if (weather === 'snow') {
    for (let i = 0; i < 180; i++) {
      ctx.fillStyle = `rgba(255,255,255,${0.5 + rng() * 0.45})`;
      ctx.beginPath();
      ctx.arc(rng() * w, rng() * h, 1.4 + rng() * 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.965, w * 0.55, 30, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  if (weather === 'sunny' && !night) {
    ctx.strokeStyle = 'rgba(74,88,96,0.6)';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    for (const [bx, by, s] of [
      [w * 0.36, h * 0.19, 12],
      [w * 0.42, h * 0.15, 9],
      [w * 0.47, h * 0.22, 7],
    ]) {
      ctx.beginPath();
      ctx.moveTo(bx - s, by);
      ctx.quadraticCurveTo(bx - s * 0.4, by - s * 0.7, bx, by);
      ctx.quadraticCurveTo(bx + s * 0.4, by - s * 0.7, bx + s, by);
      ctx.stroke();
    }
  }
  const bloom = ctx.createLinearGradient(0, h * 0.72, 0, h);
  bloom.addColorStop(0, 'rgba(255,238,210,0)');
  bloom.addColorStop(1, night ? 'rgba(110,130,180,0.12)' : 'rgba(255,238,210,0.22)');
  ctx.fillStyle = bloom;
  ctx.fillRect(0, h * 0.72, w, h * 0.28);
}

export function makeSkyTexture(weather, night) {
  return makeCanvasTexture(1024, 1024, (ctx, w, h) => drawSkyTexture(ctx, w, h, weather, night));
}
