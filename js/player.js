/**
 * player.js — the comparison stage (my swing vs a pro swing, motion-synced, with skeletons).
 * One clock `rel` = REAL seconds relative to my ball contact.
 *   my video time  = uC + rel * uSlow
 *   pro video time = warp(my video time)        (phase-by-phase sync)
 */
import { evalWarp, S } from './core.js';

const COL = { user: '#ff9b3d', pro: '#3ec8ff' };
const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];
const PHASES = {
  serve: [['准备', -9, -0.9], ['抛球', -0.9, -0.5], ['奖杯位', -0.5, -0.18], ['加速', -0.18, -0.02], ['击球', -0.02, 0.04], ['随挥', 0.04, 9]],
  other: [['准备', -9, -0.65], ['引拍', -0.65, -0.3], ['启动', -0.3, -0.12], ['加速', -0.12, -0.02], ['击球', -0.02, 0.04], ['随挥', 0.04, 9]],
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const side = () => ({ v: null, url: '', track: null, c: null, slow: 1, hand: 'R', mirror: false, crop: null });

export const P = {
  user: side(), pro: side(),
  rel: -0.6, before: 1, after: 0.5, speed: 0.25, playing: false, last: 0,
  warp: null, stroke: 'forehand', recording: null, exportSize: null, dirty: true, seq: 0,
  labels: { user: '我', pro: '' }, onTick: null,
};
let cv = null;

/* ---------------- videos ---------------- */
function videoFor(s) {
  if (!P[s].v) {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
    document.getElementById('vids').append(v); // iOS only decodes frames for videos that live in the document
    P[s].v = v;
  }
  return P[s].v;
}
function load(s, url) {
  const v = videoFor(s);
  if (P[s].url === url && v.readyState >= 2) return Promise.resolve(v);
  P[s].url = url; P[s].crop = null;
  return new Promise((res, rej) => {
    const ok = () => { off(); res(v); }, bad = () => { off(); rej(new Error('视频读取失败')); };
    const off = () => { v.removeEventListener('loadeddata', ok); v.removeEventListener('error', bad); };
    v.addEventListener('loadeddata', ok); v.addEventListener('error', bad);
    v.src = url; v.load();
  });
}
function seek(v, t) {
  t = clamp(t, 0, Math.max(0, (v.duration || 0) - 0.001));
  return new Promise((res) => {
    if (Math.abs(v.currentTime - t) < 1e-4 && !v.seeking && v.readyState >= 2) return res();
    const done = () => { clearTimeout(to); res(); };
    const to = setTimeout(done, 3000);
    v.addEventListener('seeked', done, { once: true });
    v.currentTime = t;
  });
}

/* ---------------- pair ---------------- */
export async function setPair(cfg) {
  const my = ++P.seq;
  const was = P.playing;
  pause();
  await Promise.all([load('user', cfg.user.url), load('pro', cfg.pro.url)]);
  if (my !== P.seq) return false;
  Object.assign(P.user, { track: cfg.user.track, c: cfg.user.t, slow: cfg.user.slow || 1, hand: cfg.user.hand, mirror: false, crop: null });
  Object.assign(P.pro, { track: cfg.pro.track, c: cfg.pro.t, slow: cfg.pro.slow || 1, hand: cfg.pro.hand, crop: null });
  P.pro.mirror = cfg.user.hand !== cfg.pro.hand;
  P.warp = cfg.warp || null;
  P.stroke = cfg.stroke;
  P.labels = cfg.labels || P.labels;
  setWindow(cfg.stroke === 'serve' ? -1.4 : -1.0, cfg.stroke === 'serve' ? 0.6 : 0.5);
  P.rel = -P.before;
  await Promise.all(['user', 'pro'].map((s) => seek(P[s].v, timeOf(s, P.rel))));
  if (my !== P.seq) return false;
  P.dirty = true; emit();
  if (cfg.autoplay ?? was) play();
  return true;
}
export function setWindow(a, b) { P.before = Math.max(0.2, -a); P.after = Math.max(0.1, b); P.rel = clamp(P.rel, -P.before, P.after); P.dirty = true; }
export const ready = () => !!(P.user.v && P.user.c != null && P.pro.v && P.pro.c != null);

const userTime = (rel) => P.user.c + rel * P.user.slow;
const proTime = (rel) => (P.warp ? evalWarp(P.warp, userTime(rel)) : P.pro.c + rel * P.pro.slow);
const timeOf = (s, rel) => (s === 'user' ? userTime(rel) : proTime(rel));
function proRatio(rel) {
  if (!P.warp) return P.pro.slow / P.user.slow;
  const h = 0.02;
  return Math.max(0.05, (proTime(rel + h) - proTime(rel - h)) / (2 * h * P.user.slow));
}
export function phaseAt(rel) {
  for (const [n, a, b] of PHASES[P.stroke === 'serve' ? 'serve' : 'other']) if (rel >= a && rel < b) return n;
  return '';
}

/* ---------------- transport ---------------- */
export function play() {
  if (!ready()) return;
  P.playing = true; P.last = performance.now();
  if (P.rel >= P.after - 0.001) P.rel = -P.before;
  for (const s of ['user', 'pro']) { P[s].v.playbackRate = 1; P[s].v.currentTime = timeOf(s, P.rel); }
  emit();
}
export function pause() { P.playing = false; for (const s of ['user', 'pro']) P[s].v?.pause(); emit(); }
export const toggle = () => (P.playing ? pause() : play());
export function setSpeed(r) { P.speed = r; P.last = performance.now(); emit(); }
export function setRel(r) {
  P.rel = clamp(r, -P.before, P.after);
  if (!P.playing && ready()) for (const s of ['user', 'pro']) { P[s].v.pause(); P[s].v.currentTime = clamp(timeOf(s, P.rel), 0, (P[s].v.duration || 1) - 0.001); }
  P.dirty = true; emit();
}
export function step(dir) {
  if (!ready()) return;
  pause();
  const dU = 1 / 30 / P.user.slow, dP = 1 / 30 / (proRatio(P.rel) * P.user.slow);
  setRel(P.rel + dir * Math.min(dU, dP));
}
const emit = () => P.onTick?.(P);

function tick(now) {
  const dt = Math.min(0.1, (now - P.last) / 1000);
  P.last = now;
  if (P.user.v.seeking || P.pro.v.seeking) { P.stall = (P.stall || 0) + dt; if (P.stall < 1.5) return; }
  P.stall = 0;
  P.rel += dt * P.speed;
  if (P.rel > P.after) {
    if (P.recording) { P.recording(); return; }
    P.rel = -P.before; // loop
    for (const s of ['user', 'pro']) P[s].v.currentTime = timeOf(s, P.rel);
    return;
  }
  for (const s of ['user', 'pro']) {
    const v = P[s].v, target = timeOf(s, P.rel);
    const base = P.speed * P.user.slow * (s === 'user' ? 1 : proRatio(P.rel));
    const err = v.currentTime - target;
    if (base >= 0.0625 && base <= 16) {
      // invisible drift correction: exact rate inside a 50 ms band, at most ±6 % outside, seek when far off
      const over = Math.abs(err) - 0.05;
      const adj = P.recording || over <= 0 ? 1 : clamp(1 - Math.sign(err) * over * 2, 0.94, 1.06);
      const r = clamp(base * adj, 0.0625, 16);
      if (Math.abs(v.playbackRate - r) > 0.002) v.playbackRate = r;
      if (v.paused) v.play().catch(() => {});
      if (Math.abs(err) > Math.max(0.12, base * 0.4)) v.currentTime = target;
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(err) > 1 / 60) v.currentTime = target;
    }
  }
  emit();
}

/* ---------------- export helpers ---------------- */
/** Lay out one window (seek both sides) without playing. */
export async function prepare(a, b, speed) {
  if (!ready()) return false;
  pause();
  setWindow(a, b);
  P.speed = speed;
  P.rel = -P.before;
  await Promise.all(['user', 'pro'].map((s) => seek(P[s].v, timeOf(s, P.rel))));
  P.dirty = true;
  return true;
}
/** Play the prepared window once; resolves at its end. */
export function runOnce() {
  return new Promise((res) => { P.recording = () => { P.recording = null; pause(); res(); }; play(); });
}

/* ---------------- drawing ---------------- */
function poseAt(track, t) {
  if (!track) return null;
  const x = t / track.step, i = Math.floor(x), f = x - i;
  const a = track.fr[i], b = track.fr[i + 1];
  if (!a) return b || null;
  if (!b) return a;
  return { l: a.l.map((p, k) => [p[0] + (b.l[k][0] - p[0]) * f, p[1] + (b.l[k][1] - p[1]) * f, Math.min(p[2], b.l[k][2])]) };
}
const L = (pose, j) => pose.l[S[j]];

function playerBox(s) {
  const o = P[s], tr = o.track, t = o.v.currentTime;
  if (!tr) return null;
  const span = 0.3 * o.slow, boxes = [];
  for (let i = Math.max(0, Math.floor((t - span) / tr.step)); i <= Math.min(tr.fr.length - 1, Math.ceil((t + span) / tr.step)); i++) {
    const f = tr.fr[i]; if (!f) continue;
    let x0 = 1, x1 = 0, y0 = 1, y1 = 0, n = 0;
    for (const p of f.l) { if (p[2] < 0.3) continue; x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); n++; }
    if (n >= 6 && y1 - y0 > 0.03) boxes.push({ x0, x1, y0, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, h: y1 - y0 });
  }
  if (!boxes.length) return null;
  const med = (a) => [...a].sort((p, q) => p - q)[a.length >> 1];
  const mcx = med(boxes.map((b) => b.cx)), mcy = med(boxes.map((b) => b.cy)), mh = med(boxes.map((b) => b.h));
  const ok = boxes.filter((b) => Math.abs(b.cx - mcx) < mh * 0.8 && Math.abs(b.cy - mcy) < mh * 0.5 && b.h < mh * 1.6);
  if (!ok.length) return null;
  const x0 = Math.min(...ok.map((b) => b.x0)), x1 = Math.max(...ok.map((b) => b.x1));
  const y0 = Math.min(...ok.map((b) => b.y0)), y1 = Math.max(...ok.map((b) => b.y1)), h = y1 - y0;
  return { x0: Math.max(0, x0 - h * 0.3), x1: Math.min(1, x1 + h * 0.3), y0: Math.max(0, y0 - h * 0.3), y1: Math.min(1, y1 + h * 0.12) };
}

/** Draw one side zoomed onto the player; returns the virtual full-frame rect for skeleton mapping. */
function drawSide(g, s, box) {
  const o = P[s], v = o.v, vw = v.videoWidth, vh = v.videoHeight;
  let crop = { x: 0, y: 0, w: 1, h: 1 };
  const bb = playerBox(s);
  if (bb) {
    const k = (box.w / box.h) / (vw / vh);
    let h = Math.max(bb.y1 - bb.y0, (bb.x1 - bb.x0) / k), w = h * k;
    if (h > 1) { h = 1; w = k; }
    if (w > 1) { w = 1; h = 1 / k; }
    h = Math.min(1, h); w = Math.min(1, w);
    const cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2;
    const tgt = { x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h), w, h };
    const a = P.playing ? 0.12 : 0.4;
    o.crop = o.crop ? { x: o.crop.x + (tgt.x - o.crop.x) * a, y: o.crop.y + (tgt.y - o.crop.y) * a, w: o.crop.w + (tgt.w - o.crop.w) * a, h: o.crop.h + (tgt.h - o.crop.h) * a } : tgt;
    if (Math.abs(o.crop.x - tgt.x) + Math.abs(o.crop.w - tgt.w) > 0.002) P.dirty = true;
    crop = o.crop;
  }
  const sx = crop.x * vw, sy = crop.y * vh, sw = crop.w * vw, sh = crop.h * vh;
  const sc = Math.min(box.w / sw, box.h / sh), rw = sw * sc, rh = sh * sc;
  const r = { x: box.x + (box.w - rw) / 2, y: box.y + (box.h - rh) / 2, w: rw, h: rh };
  g.save();
  g.beginPath(); g.rect(box.x, box.y, box.w, box.h); g.clip();
  if (o.mirror) { g.translate(r.x * 2 + r.w, 0); g.scale(-1, 1); }
  if (v.readyState >= 2) g.drawImage(v, sx, sy, sw, sh, r.x, r.y, r.w, r.h);
  g.restore();
  const fw = r.w / crop.w, fh = r.h / crop.h;
  return { x: o.mirror ? r.x - (1 - crop.x - crop.w) * fw : r.x - crop.x * fw, y: r.y - crop.y * fh, w: fw, h: fh, mirror: o.mirror, clip: r };
}
function drawSkel(g, pose, rect, color) {
  if (!pose) return;
  const pt = (j) => { const p = L(pose, j); return [rect.x + (rect.mirror ? 1 - p[0] : p[0]) * rect.w, rect.y + p[1] * rect.h, p[2]]; };
  const lw = Math.max(2, rect.clip.h / 140);
  g.save(); g.lineCap = 'round'; g.lineWidth = lw; g.strokeStyle = color;
  for (const [a, b] of BONES) { const p = pt(a), q = pt(b); if (p[2] < 0.3 || q[2] < 0.3) continue; g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); g.stroke(); }
  g.fillStyle = '#fff';
  for (const j of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) { const p = pt(j); if (p[2] < 0.3) continue; g.beginPath(); g.arc(p[0], p[1], lw * 0.9, 0, 7); g.fill(); }
  g.restore();
}
function label(g, text, x, y, color, size, align = 'left') {
  g.font = `700 ${size}px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
  const w = g.measureText(text).width, x0 = align === 'right' ? x - w - 16 : align === 'center' ? x - w / 2 - 8 : x;
  g.fillStyle = 'rgba(0,0,0,.65)'; g.beginPath(); g.roundRect ? g.roundRect(x0, y, w + 16, size * 1.5, 6) : g.rect(x0, y, w + 16, size * 1.5); g.fill();
  g.fillStyle = color; g.fillText(text, x0 + 8, y + size * 1.12);
}

/** Is the stage stacked (portrait phone) or side by side? */
export const stacked = () => {
  if (P.exportSize) return P.exportSize.h > P.exportSize.w;
  return cv && cv.clientHeight > cv.clientWidth * 1.05;
};

function draw() {
  const W = P.exportSize ? P.exportSize.w : Math.round(cv.clientWidth * devicePixelRatio);
  const H = P.exportSize ? P.exportSize.h : Math.round(cv.clientHeight * devicePixelRatio);
  if (!W || !H) return;
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const g = cv.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  if (!ready()) return;
  const gap = Math.round(3 * (P.exportSize ? 1 : devicePixelRatio));
  const st = stacked();
  const bu = st ? { x: 0, y: 0, w: W, h: H / 2 - gap } : { x: 0, y: 0, w: W / 2 - gap, h: H };
  const bp = st ? { x: 0, y: H / 2 + gap, w: W, h: H / 2 - gap } : { x: W / 2 + gap, y: 0, w: W / 2 - gap, h: H };
  const fs = Math.round(Math.max(13, Math.min(W, H) / 26));
  for (const [s, box] of [['user', bu], ['pro', bp]]) {
    const r = drawSide(g, s, box);
    g.save(); g.beginPath(); g.rect(box.x, box.y, box.w, box.h); g.clip();
    drawSkel(g, poseAt(P[s].track, P[s].v.currentTime), r, COL[s]);
    g.restore();
    label(g, P.labels[s], box.x + 8, box.y + 8, COL[s], fs);
  }
  const realU = (P.user.v.currentTime - P.user.c) / P.user.slow;
  const ph = phaseAt(realU);
  if (ph) label(g, ph, W / 2, st ? H / 2 - fs * 0.8 : H - fs * 2.2, ph === '击球' ? '#ffb547' : '#c6f135', Math.round(fs * 1.1), 'center');
  label(g, `${P.speed}×`, W - 8, H - fs * 2, '#c6f135', fs, 'right');
}

function loop(now) {
  requestAnimationFrame(loop);
  if (P.playing && ready()) tick(now);
  if (P.playing || P.dirty || P.exportSize) { P.dirty = false; draw(); }
}
export function init(canvas) {
  cv = canvas;
  new ResizeObserver(() => { P.dirty = true; }).observe(cv);
  requestAnimationFrame(loop);
  window.__P = P;
  window.__dbg = debugErr;
}
export function debugErr() {
  if (!ready()) return null;
  return { u: P.user.v.currentTime - userTime(P.rel), p: P.pro.v.currentTime - proTime(P.rel), rel: P.rel, playing: P.playing };
}
