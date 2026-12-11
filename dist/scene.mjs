/**
 * Native Canvas scenery for the deterministic pop-up shop simulation.
 * Customer locations come from the engine's queue/active ID lists. Nothing in
 * this module advances the simulation, changes staffing, or computes metrics.
 */

const W = 1000;
const H = 650;
const STATIONS = [
  { id: 'order', x: 82, label: '點單', accent: '#b16a39' },
  { id: 'make', x: 267, label: '調飲', accent: '#c77a3f' },
  { id: 'pickup', x: 452, label: '取餐', accent: '#477a6c' },
];
const MAX_VISIBLE_QUEUE = 7;
const C = {
  paper: '#f6f3e9', floor: '#e8e3d5', floorLight: '#f1eddf',
  teal: '#28594f', tealDark: '#173f38', tealLight: '#527f6e',
  cream: '#fff4da', creamShade: '#e9d9b9', wood: '#ccab79',
  woodLight: '#e8cda1', orange: '#e69a4c', orangeLight: '#f8ca82',
  ink: '#243f38', white: '#fffdf6', line: '#d5cfbf',
};

const iso = (x, y, z = 0) => ({
  x: 180 + x * 1.04 + y * 0.46,
  y: 346 + x * 0.174 - y * 0.5 - z,
});
const FACE_ANGLE = Math.atan2(0.174, 1.04);
const FONT = '"Noto Sans TC", "Noto Sans CJK TC", "PingFang TC", "Microsoft JhengHei", sans-serif';
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

function hash(value) {
  const s = String(value);
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function path(ctx, points, close = true) {
  ctx.beginPath();
  points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
  if (close) ctx.closePath();
}

function polygon(ctx, points, fill, stroke, width = 1) {
  path(ctx, points);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(); }
}

function rounded(ctx, x, y, width, height, radius, fill, stroke, lineWidth = 1) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineWidth; ctx.stroke(); }
}

function ellipse(ctx, x, y, rx, ry, fill, rotation = 0) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, rotation, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

function line(ctx, points, color, width = 1) {
  path(ctx, points, false);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
}

function prism(ctx, x, y, z, width, depth, height, top, front, side) {
  const a = iso(x, y, z);
  const b = iso(x + width, y, z);
  const d = iso(x + width, y + depth, z);
  const at = iso(x, y, z + height);
  const bt = iso(x + width, y, z + height);
  const ct = iso(x, y + depth, z + height);
  const dt = iso(x + width, y + depth, z + height);
  polygon(ctx, [a, b, bt, at], front);
  polygon(ctx, [b, d, dt, bt], side);
  polygon(ctx, [at, bt, dt, ct], top);
}

function onFace(ctx, x, y, topZ, paint) {
  const p = iso(x, y, topZ);
  ctx.save();
  ctx.transform(1.04, 0.174, 0, 1, p.x, p.y);
  paint();
  ctx.restore();
}

function text(ctx, value, x, y, size, color, weight = 600, align = 'left') {
  ctx.font = `${weight} ${size}px ${FONT}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(value, x, y);
}

function drawBackdrop(ctx) {
  ctx.fillStyle = C.paper;
  ctx.fillRect(0, 0, W, H);
  const sunlight = ctx.createRadialGradient(765, 115, 10, 765, 115, 420);
  sunlight.addColorStop(0, '#f9edce');
  sunlight.addColorStop(1, '#f6f3e900');
  ctx.fillStyle = sunlight;
  ctx.fillRect(0, 0, W, H);

  ellipse(ctx, 883, 106, 52, 52, '#ede8d7');
  ellipse(ctx, 883, 106, 37, 37, '#f9f4e4');
  line(ctx, [{ x: 882, y: 41 }, { x: 882, y: 31 }], '#ddd5bd', 2);
  line(ctx, [{ x: 940, y: 76 }, { x: 949, y: 71 }], '#ddd5bd', 2);
  line(ctx, [{ x: 944, y: 133 }, { x: 954, y: 136 }], '#ddd5bd', 2);

  // Small, stable paper flecks: no randomness or simulation dependence.
  for (let i = 0; i < 92; i += 1) {
    const x = (i * 173 + 47) % W;
    const y = (i * 97 + 31) % H;
    ellipse(ctx, x, y, 0.55, 0.55, '#c5baa423');
  }
}

function drawGround(ctx) {
  const corners = [iso(-25, -290), iso(660, -290), iso(660, 180), iso(-25, 180)];
  ctx.save();
  ctx.shadowColor = '#294b3820';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 16;
  polygon(ctx, corners, C.floor);
  ctx.restore();
  polygon(ctx, [corners[0], corners[1], { x: corners[1].x, y: corners[1].y + 9 },
    { x: corners[0].x, y: corners[0].y + 9 }], '#d1cbb9');
  polygon(ctx, [corners[1], corners[2], { x: corners[2].x, y: corners[2].y + 9 },
    { x: corners[1].x, y: corners[1].y + 9 }], '#c4c2ac');
  polygon(ctx, corners, C.floorLight, '#ddd6c4', 1.2);
  ctx.save();
  path(ctx, corners);
  ctx.clip();
  for (let x = -25; x <= 700; x += 68) {
    line(ctx, [iso(x, -290), iso(x, 180)], '#ddd7c7', 0.8);
  }
  for (let y = -290; y <= 180; y += 58) {
    line(ctx, [iso(-25, y), iso(660, y)], '#ddd7c7', 0.8);
  }
  // Warm, long afternoon shadow of the stall.
  polygon(ctx, [iso(0, 105), iso(555, 105), iso(620, -80), iso(70, -80)], '#52684c0d');
  ctx.restore();

  STATIONS.forEach((station) => {
    ctx.save();
    ctx.setLineDash([2, 8]);
    line(ctx, [iso(station.x, -83), iso(station.x, -305)], '#b6baa680', 1.2);
    ctx.restore();
  });
  [0, 1].forEach((i) => {
    const a = iso(STATIONS[i].x + 48, -40);
    const b = iso(STATIONS[i + 1].x - 49, -40);
    line(ctx, [a, b], '#d7b57c', 3.2);
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const n = 7;
    line(ctx, [{ x: b.x - n * Math.cos(angle - 0.55), y: b.y - n * Math.sin(angle - 0.55) }, b,
      { x: b.x - n * Math.cos(angle + 0.55), y: b.y - n * Math.sin(angle + 0.55) }], '#d7b57c', 3.2);
  });
}

function drawTree(ctx, x, y, size, variant = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  ellipse(ctx, 12, 5, 39, 12, '#284d3820');
  polygon(ctx, [{ x: -24, y: -30 }, { x: 24, y: -30 }, { x: 18, y: 0 }, { x: -18, y: 0 }], '#c98558');
  polygon(ctx, [{ x: 0, y: -30 }, { x: 24, y: -30 }, { x: 18, y: 0 }, { x: 0, y: 0 }], '#b9714e');
  ellipse(ctx, 0, -30, 24, 7, '#dfa879');
  ellipse(ctx, 0, -30, 19, 4.5, '#635348');
  line(ctx, [{ x: 0, y: -31 }, { x: -2, y: -97 }], '#886947', 8);
  line(ctx, [{ x: -1, y: -65 }, { x: -18, y: -92 }], '#886947', 4);
  line(ctx, [{ x: -1, y: -73 }, { x: 20, y: -105 }], '#886947', 4);
  const greens = variant ? ['#537b56', '#6c9664', '#8aac74'] : ['#407463', '#5c8d6c', '#78a67c'];
  ellipse(ctx, 17, -108, 32, 29, greens[0]);
  ellipse(ctx, -20, -100, 31, 31, greens[0]);
  ellipse(ctx, -5, -126, 33, 30, greens[1]);
  ellipse(ctx, 14, -121, 25, 24, greens[1]);
  ellipse(ctx, -15, -123, 21, 21, greens[2]);
  for (let i = 0; i < 9; i += 1) {
    const lx = ((i * 19) % 52) - 26;
    const ly = -103 - ((i * 13) % 35);
    line(ctx, [{ x: lx, y: ly }, { x: lx + 4, y: ly - 3 }], '#ecf0c55c', 2);
  }
  ctx.restore();
}

function drawSmallPlant(ctx, x, y, scale = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ellipse(ctx, 2, 2, 15, 5, '#29473421');
  polygon(ctx, [{ x: -11, y: -16 }, { x: 11, y: -16 }, { x: 8, y: 0 }, { x: -8, y: 0 }], '#c68058');
  ellipse(ctx, 0, -16, 11, 3.5, '#dfaa7e');
  for (let i = 0; i < 7; i += 1) {
    const angle = -Math.PI + i * Math.PI / 6;
    const ex = Math.cos(angle) * 15;
    const ey = -18 + Math.sin(angle) * 24;
    line(ctx, [{ x: 0, y: -15 }, { x: ex, y: ey }], '#426d53', 2);
    ellipse(ctx, ex, ey, 4.5, 10, i % 2 ? '#6a9667' : '#4d7e5b', angle + Math.PI / 2);
  }
  ctx.restore();
}

function drawRearStructure(ctx) {
  prism(ctx, -5, -3, 0, 546, 132, 10, '#d6c098', '#b99d71', '#ac9068');
  prism(ctx, 0, 116, 10, 535, 10, 159, '#d8bd8c', '#f1e4c9', '#d5ba89');
  for (let x = 15; x < 530; x += 32) {
    line(ctx, [iso(x, 115, 20), iso(x, 115, 166)], '#e2d3b5', 1);
  }
  [0, 526].forEach((x) => {
    prism(ctx, x, 112, 10, 9, 12, 205, '#dcc393', '#c9a878', '#b79666');
  });

  // Back shelf and a concise physical menu; these are scenery, never metrics.
  prism(ctx, 29, 94, 103, 122, 23, 5, '#cba976', '#b79161', '#aa855b');
  for (let i = 0; i < 4; i += 1) {
    const p = iso(43 + i * 27, 104, 110);
    rounded(ctx, p.x - 7, p.y - 20, 14, 20, 3, ['#aaa66a', '#cc9a68', '#79917a', '#d3b181'][i]);
    rounded(ctx, p.x - 8, p.y - 23, 16, 5, 2, C.teal);
    rounded(ctx, p.x - 4, p.y - 13, 8, 7, 1, '#f6edda');
  }
  onFace(ctx, 350, 114, 146, () => {
    rounded(ctx, 0, 0, 117, 49, 4, C.tealDark, '#bda77b', 2);
    text(ctx, '每天，現泡一點好心情', 58, 16, 9, '#f5e8c9', 500, 'center');
    line(ctx, [{ x: 16, y: 28 }, { x: 100, y: 28 }], '#e2c88c78', 1);
    text(ctx, 'FRESHLY MADE', 58, 38, 8, '#baccac', 600, 'center');
  });
  // Small clock, deliberately without a simulated time readout.
  const clock = iso(273, 112, 138);
  ellipse(ctx, clock.x, clock.y, 15, 15, '#cbae7c');
  ellipse(ctx, clock.x, clock.y, 12.3, 12.3, '#fff8e8');
  line(ctx, [{ x: clock.x, y: clock.y - 7 }, clock, { x: clock.x + 5, y: clock.y + 3 }], C.teal, 1.8);
  ellipse(ctx, clock.x, clock.y, 1.6, 1.6, C.teal);
}

function drawCounter(ctx, stations) {
  prism(ctx, 0, -8, 10, 535, 75, 62, '#dec295', '#f3e6cd', '#c9ae80');
  prism(ctx, -5, -13, 72, 545, 84, 7, '#edd4aa', '#caab7a', '#bca073');
  prism(ctx, 0, -9, 10, 535, 2, 12, C.teal, C.teal, C.tealDark);
  for (let x = 9; x < 530; x += 17) {
    line(ctx, [iso(x, -8.5, 25), iso(x, -8.5, 68)], '#e5d4b6', 0.8);
  }
  [173, 359].forEach((x) => {
    line(ctx, [iso(x, -10, 23), iso(x, -10, 70)], '#cfb68c', 2);
    line(ctx, [iso(x, -6, 79.3), iso(x, 69, 79.3)], '#b99f783f', 1);
  });
  STATIONS.forEach((station, i) => {
    const p = iso(station.x, -13, 47);
    const active = Boolean(stations[i]?.active?.length);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(FACE_ANGLE);
    rounded(ctx, -65, -16, 130, 32, 7, '#fff8e6', '#dcc299', 1.1);
    ellipse(ctx, -44, 0, 10, 10, station.accent);
    text(ctx, String(i + 1).padStart(2, '0'), -44, 0.5, 8.5, '#fff8e9', 800, 'center');
    text(ctx, station.label, -25, 0, 15, C.tealDark, 800);
    ellipse(ctx, 50, 0, 3, 3, active ? '#73a479' : '#d7d4bf');
    ctx.restore();
  });
}

function drawCup(ctx, x, y, fill = '#d69a50', scale = 1, straw = false) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ellipse(ctx, 1, 1, 8, 3, '#2947341e');
  polygon(ctx, [{ x: -7, y: -19 }, { x: 7, y: -19 }, { x: 5, y: 0 }, { x: -5, y: 0 }], '#fff9e9');
  polygon(ctx, [{ x: -5.7, y: -14 }, { x: 5.7, y: -14 }, { x: 4.7, y: -2 }, { x: -4.7, y: -2 }], fill);
  ellipse(ctx, 0, -19, 7.7, 2.6, '#f9f7ec');
  ellipse(ctx, 0, -19.5, 5.7, 1.4, '#d7c5a8');
  ellipse(ctx, 0, -9, 3.3, 3.3, '#f9edce');
  if (straw) line(ctx, [{ x: 2, y: -18.5 }, { x: 4, y: -31 }], C.teal, 2.4);
  line(ctx, [{ x: -4, y: -15 }, { x: -3.5, y: -5 }], '#ffffff88', 1.2);
  ctx.restore();
}

function drawEquipment(ctx, stations, t, reducedMotion, working) {
  // Point of sale, receipt roll and a pen cup.
  prism(ctx, 38, 26, 79, 43, 30, 9, '#366457', '#285247', '#21483f');
  prism(ctx, 47, 38, 88, 31, 9, 32, '#446e5d', '#274e43', '#1c4037');
  onFace(ctx, 50, 37.5, 117, () => {
    rounded(ctx, 0, 0, 25, 20, 2, '#9bbfb1');
    rounded(ctx, 4, 4, 17, 3, 1, '#edf3dc');
    rounded(ctx, 4, 11, 6, 5, 1, '#d9e8c7');
    rounded(ctx, 13, 11, 8, 5, 1, '#d9e8c7');
  });
  const receipt = iso(98, 23, 80);
  rounded(ctx, receipt.x - 9, receipt.y - 6, 21, 8, 2, '#f7f3e9');
  line(ctx, [{ x: receipt.x - 4, y: receipt.y - 3 }, { x: receipt.x + 6, y: receipt.y - 1.5 }], '#a7ac98', 1);
  const pens = iso(124, 61, 80);
  rounded(ctx, pens.x - 6, pens.y - 15, 12, 15, 2, '#b17f55');
  line(ctx, [{ x: pens.x - 3, y: pens.y - 12 }, { x: pens.x - 5, y: pens.y - 27 }], C.teal, 2.5);
  line(ctx, [{ x: pens.x + 3, y: pens.y - 12 }, { x: pens.x + 4, y: pens.y - 24 }], C.orange, 2.5);

  // Tea boiler with visible kettle, taps and a little warming light.
  prism(ctx, 192, 28, 79, 57, 34, 43, '#e8e4d4', '#c5cbbd', '#a6b9ac');
  onFace(ctx, 196, 27.5, 117, () => {
    rounded(ctx, 0, 0, 49, 22, 3, '#426a5c');
    rounded(ctx, 5, 4, 20, 13, 2, '#789581');
    ellipse(ctx, 38, 9, 3, 3, '#e7bd6d');
    line(ctx, [{ x: 9, y: 24 }, { x: 9, y: 31 }], '#667f71', 3);
    line(ctx, [{ x: 33, y: 24 }, { x: 33, y: 31 }], '#667f71', 3);
  });
  const boiler = iso(212, 45, 122);
  ellipse(ctx, boiler.x, boiler.y - 6, 18, 7, '#c1cabb');
  ellipse(ctx, boiler.x, boiler.y - 9, 15, 4, '#f0efde');
  rounded(ctx, boiler.x - 5, boiler.y - 15, 10, 5, 2, C.tealDark);

  const shaker = iso(284, 26, 80);
  const wobble = working && !reducedMotion ? Math.sin(t * 9) * 1.8 : 0;
  ctx.save();
  ctx.translate(shaker.x, shaker.y);
  ctx.rotate(wobble * 0.03);
  polygon(ctx, [{ x: -9, y: -30 }, { x: 9, y: -30 }, { x: 7, y: 0 }, { x: -7, y: 0 }], '#c3d2c7');
  ellipse(ctx, 0, -30, 9, 3, '#edf0df');
  rounded(ctx, -5, -35, 10, 5, 2, '#9eafa1');
  line(ctx, [{ x: -4, y: -25 }, { x: -3, y: -5 }], '#f1f5e8', 2);
  ctx.restore();

  // Ingredient bottles and a small bowl of oranges.
  for (let i = 0; i < 2; i += 1) {
    const p = iso(314 + i * 24, 65, 80);
    rounded(ctx, p.x - 6, p.y - 26, 12, 26, 3, i ? '#aaad71' : '#d3a064');
    rounded(ctx, p.x - 4, p.y - 34, 8, 10, 1, C.teal);
    line(ctx, [{ x: p.x - 4, y: p.y - 34 }, { x: p.x + 7, y: p.y - 34 }], C.teal, 3);
    rounded(ctx, p.x - 5, p.y - 17, 10, 9, 1, '#f3ead2');
  }
  const bowl = iso(363, 51, 80);
  ellipse(ctx, bowl.x, bowl.y - 4, 17, 7, '#b98e5c');
  ellipse(ctx, bowl.x - 8, bowl.y - 9, 6.5, 6.5, '#df9545');
  ellipse(ctx, bowl.x + 6, bowl.y - 10, 7, 7, '#efad53');
  ellipse(ctx, bowl.x - 1, bowl.y - 15, 6.5, 6.5, '#f4bb66');
  ellipse(ctx, bowl.x + 4, bowl.y - 21, 5, 2.2, '#60805a', -0.5);

  // Stacked empty cups are static equipment, not a fabricated order count.
  const stack = iso(395, 55, 80);
  for (let i = 0; i < 3; i += 1) drawCup(ctx, stack.x, stack.y - i * 4, '#eadfc5', 0.8);
  prism(ctx, 425, 8, 79, 85, 50, 3, '#658b76', '#46725e', '#345f4f');
  const readyIds = [...(stations[2]?.active || []), ...(stations[2]?.queue || [])];
  readyIds.slice(0, 4).forEach((id, i) => {
    const p = iso(440 + (i % 3) * 23, 22 + Math.floor(i / 3) * 24, 83);
    drawCup(ctx, p.x, p.y, ['#d5a057', '#9eac78', '#c9a27a'][hash(id) % 3], 0.9, true);
  });
  const plant = iso(513, 58, 81);
  drawSmallPlant(ctx, plant.x, plant.y, 0.58);

  if (working) {
    const steam = iso(225, 49, 131);
    ctx.save();
    ctx.strokeStyle = '#fffef2c9';
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    for (let i = 0; i < 2; i += 1) {
      const shift = reducedMotion ? 0 : Math.sin(t * 2 + i) * 2;
      ctx.beginPath();
      ctx.moveTo(steam.x + i * 10, steam.y - 2);
      ctx.bezierCurveTo(steam.x - 7 + i * 10 + shift, steam.y - 10,
        steam.x + 7 + i * 10 - shift, steam.y - 17, steam.x + i * 10, steam.y - 25);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawRoof(ctx) {
  const strips = 14;
  const width = 555;
  const step = width / strips;
  for (let i = 0; i < strips; i += 1) {
    const x = -10 + i * step;
    const stripe = i % 2 ? '#3c6d5e' : '#f7edcf';
    polygon(ctx, [iso(x, 134, 222), iso(x + step + 0.3, 134, 222),
      iso(x + step + 0.3, -19, 205), iso(x, -19, 205)], stripe);
    const a = iso(x, -19, 205);
    const b = iso(x + step + 0.3, -19, 205);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(b.x, b.y + 11);
    ctx.quadraticCurveTo((a.x + b.x) / 2, (a.y + b.y) / 2 + 22, a.x, a.y + 11);
    ctx.closePath();
    ctx.fillStyle = i % 2 ? '#2a594e' : '#e9dcbd';
    ctx.fill();
  }
  line(ctx, [iso(-10, 134, 222), iso(545, 134, 222)], '#ddcba3', 3);
  line(ctx, [iso(-10, -19, 205), iso(545, -19, 205)], '#244d4140', 1.2);

  // A real sign attached to the awning, rather than another floating UI panel.
  const sign = iso(263, -22, 212);
  ctx.save();
  ctx.translate(sign.x, sign.y);
  ctx.rotate(FACE_ANGLE);
  ctx.shadowColor = '#153e3b36';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 5;
  rounded(ctx, -116, -27, 232, 58, 10, '#f7e9bd');
  ctx.shadowColor = 'transparent';
  rounded(ctx, -110, -21, 220, 46, 7, '#fff5d8', '#dcc082', 1);
  text(ctx, '小日子茶所', 0, -3, 24, C.tealDark, 800, 'center');
  text(ctx, 'POP-UP TEA  /  48H', 0, 17, 8.5, '#a67437', 700, 'center');
  ellipse(ctx, -101, 2, 2, 2, '#b69350');
  ellipse(ctx, 101, 2, 2, 2, '#b69350');
  ctx.restore();
}

function drawFrontPosts(ctx) {
  [0, 527].forEach((x) => {
    prism(ctx, x, -3, 10, 8, 9, 195, '#d8bd8a', '#c7a776', '#b39262');
    prism(ctx, x - 2, -5, 5, 12, 13, 8, '#315e4e', '#325d4d', '#234a3c');
  });
}

function drawSandwichBoard(ctx) {
  const p = iso(610, -59);
  ctx.save();
  ctx.translate(p.x, p.y);
  ellipse(ctx, 8, 2, 37, 11, '#314d3920');
  line(ctx, [{ x: 15, y: -72 }, { x: 32, y: 0 }], '#b79262', 7);
  line(ctx, [{ x: -21, y: -72 }, { x: -29, y: 3 }], '#b79262', 7);
  ctx.rotate(FACE_ANGLE);
  rounded(ctx, -32, -83, 65, 79, 4, '#c9a675');
  rounded(ctx, -27, -78, 55, 67, 2, '#2a5147');
  text(ctx, '一杯日常', 0, -62, 11.5, '#fff0c9', 700, 'center');
  line(ctx, [{ x: -17, y: -51 }, { x: 17, y: -51 }], '#b7c5a4', 1);
  text(ctx, '現泡・現作', 0, -40, 8.8, '#d7e3c2', 500, 'center');
  drawCup(ctx, 0, -17, '#dab268', 0.73, true);
  ctx.restore();
}

function drawPerson(ctx, p, options) {
  const { id, staff = false, stageIndex = 0, walking = false, t = 0,
    reducedMotion = false, carrying = false, alpha = 1, urgent = false } = options;
  const n = hash(id);
  const skins = ['#e7b997', '#d7a27c', '#bd8563', '#f0cbb0', '#a56e52'];
  const hairs = ['#413d33', '#70513b', '#282f2b', '#856248', '#4f4540'];
  const shirts = ['#b96f51', '#7c9d8c', '#d8b467', '#8e91a3', '#b89689', '#5d8079', '#c5b88c'];
  const skin = skins[n % skins.length];
  const hair = hairs[(n >>> 3) % hairs.length];
  const shirt = staff ? '#f7ecd2' : shirts[(n >>> 6) % shirts.length];
  const apron = ['#315f53', '#4b7461', '#315f53'][stageIndex];
  const wave = reducedMotion ? 0 : Math.sin(t * (walking ? 9 : 2) + (n % 15));
  const bob = walking ? wave * 1.05 : wave * 0.25;
  const foot = walking ? wave * 3 : 0;
  const facing = (n >>> 10) % 3 === 0 ? -1 : 1;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(p.x, p.y);
  if (staff) ctx.scale(1.24, 1.24);
  ellipse(ctx, 2, 1, 16, 5, '#2a433324');
  ctx.translate(0, bob);
  line(ctx, [{ x: -5, y: -22 }, { x: -5 - foot, y: -5 }], '#465249', 6);
  line(ctx, [{ x: 5, y: -22 }, { x: 5 + foot, y: -5 }], '#465249', 6);
  rounded(ctx, -10 - foot, -5, 9, 5, 2, '#34443b');
  rounded(ctx, 2 + foot, -5, 9, 5, 2, '#34443b');

  if (!staff && n % 4 === 0) {
    rounded(ctx, -17 * facing - (facing > 0 ? 0 : 8), -44, 10, 23, 4, '#aa825b');
  }
  rounded(ctx, -13, -48, 26, 29, 8, shirt);
  // Short sleeves and relaxed arms keep figures readable at small sizes.
  line(ctx, [{ x: -12, y: -40 }, { x: -16, y: -25 }], skin, 5);
  line(ctx, [{ x: -12, y: -43 }, { x: -14, y: -36 }], shirt, 7);
  const handY = staff && !reducedMotion ? -26 + Math.sin(t * 4 + n % 7) * 2 : -24;
  line(ctx, [{ x: 12, y: -40 }, { x: 16, y: carrying ? -32 : handY }], skin, 5);
  line(ctx, [{ x: 12, y: -43 }, { x: 14, y: -36 }], shirt, 7);
  if (staff) {
    rounded(ctx, -9, -40, 18, 23, 2, apron);
    line(ctx, [{ x: -7, y: -47 }, { x: -6, y: -39 }], apron, 3);
    line(ctx, [{ x: 7, y: -47 }, { x: 6, y: -39 }], apron, 3);
    rounded(ctx, -5, -30, 10, 7, 2, '#75917b');
    ellipse(ctx, 0, -35, 2.1, 2.1, '#e8c577');
  } else if (n % 3 === 0) {
    line(ctx, [{ x: -9, y: -44 }, { x: 7, y: -22 }], '#49614b', 2);
    rounded(ctx, 3, -28, 12, 10, 3, '#c49b6e');
  }
  rounded(ctx, -4, -53, 8, 10, 2, skin);
  ellipse(ctx, 0, -61, 11, 12, hair);
  ellipse(ctx, facing * 1.7, -59, 9.7, 10.6, skin);
  ellipse(ctx, -8 * facing, -59, 3, 3.7, skin);
  ctx.beginPath();
  ctx.moveTo(-10, -62);
  ctx.bezierCurveTo(-12, -76, 11, -78, 12, -63);
  ctx.bezierCurveTo(6, -63, 3, -70, -1, -67);
  ctx.bezierCurveTo(-5, -64, -4, -60, -10, -59);
  ctx.closePath();
  ctx.fillStyle = hair;
  ctx.fill();
  if (!staff && n % 5 === 0) {
    ellipse(ctx, -10, -65, 6, 6, hair);
  }
  if (staff) {
    ctx.beginPath();
    ctx.arc(0, -66, 12, Math.PI, Math.PI * 2);
    ctx.fillStyle = stageIndex === 1 ? '#3c6c5b' : '#2d594b';
    ctx.fill();
    rounded(ctx, -12, -68, 28, 5, 2, '#315c4d');
    ellipse(ctx, 0, -72, 2, 2, '#dfc087');
  } else if (n % 6 === 1) {
    rounded(ctx, -11, -73, 22, 8, 4, '#bf9361');
    rounded(ctx, -13, -67, 27, 4, 2, '#ae8050');
  }
  ellipse(ctx, 4.5 * facing, -60, 1.1, 1.25, '#3a3d33');
  if (urgent) {
    line(ctx, [{ x: facing * 2, y: -63.5 }, { x: facing * 6.5, y: -62.5 }], hair, 1.2);
  } else {
    line(ctx, [{ x: facing * 3, y: -54 }, { x: facing * 6, y: -54.7 }], '#a76955', 1.1);
  }
  if (!staff && (n >>> 5) % 7 === 0) {
    line(ctx, [{ x: -4, y: -61 }, { x: 8, y: -61 }], '#526154', 1);
    ctx.strokeStyle = '#526154';
    ctx.lineWidth = 1;
    ctx.strokeRect(-4, -63, 5, 5);
    ctx.strokeRect(3, -63, 5, 5);
  }
  if (carrying) drawCup(ctx, 18, -25, '#d7ac64', 0.65, true);
  ctx.restore();
}

function buildTargets(state) {
  const targets = new Map();
  const stations = STATIONS.map((station, i) => state?.stations?.find((s) => s.id === station.id)
    || state?.stations?.[i] || { id: station.id, queue: [], active: [] });
  stations.forEach((station, stageIndex) => {
    const baseX = STATIONS[stageIndex].x;
    const active = station.active || [];
    active.forEach((id, i) => {
      const row = Math.floor(i / 5);
      const rowLength = Math.min(5, active.length - row * 5);
      targets.set(id, { x: baseX + (i % 5 - (rowLength - 1) / 2) * 27,
        y: -31 - row * 32, stageIndex, phase: 'service' });
    });
    (station.queue || []).slice(0, MAX_VISIBLE_QUEUE).forEach((id, i) => {
      targets.set(id, { x: baseX + (i % 2 ? 7 : -3), y: -98 - i * 35,
        stageIndex, phase: 'waiting' });
    });
  });
  return { targets, stations };
}

/** Create an isolated renderer. Call resize when the canvas's CSS size changes. */
export function createScene(canvas) {
  const ctx = canvas?.getContext?.('2d');
  if (!ctx) throw new TypeError('createScene requires a canvas with a 2D context.');
  const customers = new Map();
  const workers = new Map();
  let cssWidth = W;
  let cssHeight = H;
  let dpr = 1;
  let lastTime = null;
  let lastSimulationTime = null;
  let previousState = undefined;
  let destroyed = false;

  function resize() {
    if (destroyed) return;
    const rect = canvas.getBoundingClientRect?.();
    cssWidth = Math.max(1, rect?.width || canvas.clientWidth || W);
    cssHeight = Math.max(1, rect?.height || canvas.clientHeight || H);
    dpr = clamp(globalThis.devicePixelRatio || 1, 1, 2);
    const width = Math.max(1, Math.round(cssWidth * dpr));
    const height = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
  }

  function updateActors(state, targets, time, dt, reducedMotion, freshState) {
    const byId = new Map((state?.customers || []).map((customer) => [customer.id, customer]));
    const easing = reducedMotion ? 1 : 1 - Math.exp(-dt * 8);
    for (const [id, target] of targets) {
      let actor = customers.get(id);
      if (!actor) {
        actor = { x: freshState ? target.x : -90, y: freshState ? target.y : -230,
          stageIndex: target.stageIndex, alpha: 1, carrying: false };
        customers.set(id, actor);
      }
      actor.departedAt = undefined;
      actor.stageIndex = target.stageIndex;
      actor.phase = target.phase;
      actor.target = target;
      actor.alpha = 1;
      actor.carrying = false;
      const c = byId.get(id);
      actor.urgent = target.phase === 'waiting' && Number.isFinite(c?.totalWait)
        && c.totalWait > (state?.scenario?.patienceSeconds || 50) * 0.7;
    }
    for (const [id, actor] of customers) {
      if (!targets.has(id)) {
        const customer = byId.get(id);
        if (customer?.stage === 'served' || customer?.stage === 'lost') {
          if (actor.departedAt === undefined) actor.departedAt = time;
          const age = Math.max(0, time - actor.departedAt);
          if (reducedMotion || age > 2.3) { customers.delete(id); continue; }
          actor.carrying = customer.stage === 'served';
          actor.urgent = false;
          actor.alpha = clamp((2.3 - age) / 0.8, 0, 1);
          actor.target = actor.carrying ? { x: 800, y: -135 } : { x: -185, y: -260 };
        } else {
          // An overflow customer is still counted by the engine and by the
          // queue remainder marker, rather than drawn in an invented place.
          customers.delete(id);
          continue;
        }
      }
      const distance = Math.hypot(actor.target.x - actor.x, actor.target.y - actor.y);
      actor.walking = distance > 3;
      actor.x += (actor.target.x - actor.x) * easing;
      actor.y += (actor.target.y - actor.y) * easing;
    }

    // Advanced mode provides stable identities and employment states. Only
    // people who have actually arrived may appear behind a working station.
    // The allocation-only fallback keeps the original basic renderer usable.
    let roster;
    if (Array.isArray(state?.workers)) {
      roster = state.workers.filter((worker) => worker.status === 'active'
        && Number.isInteger(worker.station) && worker.station >= 0 && worker.station < 3)
        .slice(0, 6);
    } else {
      const allocation = Array.isArray(state?.allocation) ? state.allocation : [1, 2, 1];
      roster = [];
      STATIONS.forEach((_, station) => {
        const count = clamp(Number.isInteger(allocation[station]) ? allocation[station] : 0, 0, 6);
        for (let i = 0; i < count && roster.length < 6; i += 1) {
          roster.push({ id: String(roster.length), station });
        }
      });
    }
    const visibleWorkerIds = new Set(roster.map((worker) => worker.id));
    STATIONS.forEach((station, stageIndex) => {
      const assigned = roster.filter((worker) => worker.station === stageIndex);
      const count = assigned.length;
      const spacing = count > 4 ? 30 : 34;
      assigned.forEach((member, i) => {
        // Dense teams use the clear counter space beside equipment. Six
        // people at one station means that the neighbouring stations are empty.
        const denseOffset = count > 4 ? [15, 60, -25][stageIndex] : 0;
        const target = { x: station.x + denseOffset + (i - (count - 1) / 2) * spacing, y: 98 };
        let worker = workers.get(member.id);
        if (!worker) {
          worker = { ...target };
          workers.set(member.id, worker);
        }
        worker.walking = Math.hypot(target.x - worker.x, target.y - worker.y) > 3;
        worker.x += (target.x - worker.x) * easing;
        worker.y += (target.y - worker.y) * easing;
        worker.stageIndex = stageIndex;
      });
    });
    for (const id of workers.keys()) if (!visibleWorkerIds.has(id)) workers.delete(id);
  }

  function render(state, visualTimeSeconds, { reducedMotion = false, running = true } = {}) {
    if (destroyed) return;
    const time = Number.isFinite(visualTimeSeconds) ? visualTimeSeconds : 0;
    const dt = lastTime === null ? 1 / 60 : clamp(time - lastTime, 0, 0.12);
    lastTime = time;
    const reset = state !== previousState || (Number.isFinite(state?.time)
      && lastSimulationTime !== null && state.time < lastSimulationTime - 0.001);
    if (reset) {
      customers.clear();
      workers.clear();
      previousState = state;
    }
    lastSimulationTime = Number.isFinite(state?.time) ? state.time : null;
    const { targets, stations } = buildTargets(state);
    updateActors(state, targets, time, dt, reducedMotion, reset);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    ctx.fillStyle = C.paper;
    ctx.fillRect(0, 0, cssWidth, cssHeight);
    const scale = Math.min(cssWidth / W, cssHeight / H);
    ctx.translate((cssWidth - W * scale) / 2, (cssHeight - H * scale) / 2);
    ctx.scale(scale, scale);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    drawBackdrop(ctx);
    drawGround(ctx);
    drawTree(ctx, 85, 371, 0.98);
    const rearTree = iso(635, 131);
    drawTree(ctx, rearTree.x, rearTree.y, 1.08, 1);
    drawRearStructure(ctx);

    [...workers.entries()]
      .sort((a, b) => iso(a[1].x, a[1].y).y - iso(b[1].x, b[1].y).y)
      .forEach(([id, worker]) => drawPerson(ctx, iso(worker.x, worker.y, 20), {
        id: `worker-${id}`, staff: true, stageIndex: worker.stageIndex,
        walking: worker.walking, t: time, reducedMotion,
      }));

    drawCounter(ctx, stations);
    // Active work can remain frozen after a station loses all staff.
    // The app supplies running=false while paused, ready or ended.
    const equipmentWorking = running && !state?.ended
      && (state?.allocation?.[1] || 0) > 0 && Boolean(stations[1]?.active?.length);
    drawEquipment(ctx, stations, time, reducedMotion, equipmentWorking);
    drawFrontPosts(ctx);
    drawRoof(ctx);
    drawSandwichBoard(ctx);
    const sidePlant = iso(659, -121);
    drawSmallPlant(ctx, sidePlant.x, sidePlant.y, 1.12);

    [...customers.entries()]
      .sort((a, b) => iso(a[1].x, a[1].y).y - iso(b[1].x, b[1].y).y)
      .forEach(([id, actor]) => drawPerson(ctx, iso(actor.x, actor.y), {
        id, ...actor, t: time, reducedMotion,
      }));

    stations.forEach((station, i) => {
      const remaining = Math.max(0, (station.queue?.length || 0) - MAX_VISIBLE_QUEUE);
      if (!remaining) return;
      const p = iso(STATIONS[i].x - 3, -348);
      ctx.save();
      ctx.translate(p.x, p.y + 5);
      rounded(ctx, -25, -10, 50, 20, 10, '#f9f5e7', '#c9c7b3', 1);
      text(ctx, `＋${remaining} 人`, 0, 0.5, 10, C.tealDark, 700, 'center');
      ctx.restore();
    });

    // A few fallen leaves anchor the illustration without adding controls.
    [[67, 484, -0.3], [917, 489, 0.7], [804, 581, -0.6]].forEach(([x, y, r]) => {
      ellipse(ctx, x, y, 6, 2.6, '#b2b68a', r);
    });
  }

  function destroy() {
    destroyed = true;
    customers.clear();
    workers.clear();
  }

  resize();
  return { render, resize, destroy };
}
