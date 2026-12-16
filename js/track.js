/**
 * track.js — pose tracking of the user's video (MediaPipe Pose, lite model, runs on-device).
 * Output format matches core.js: { step, n, duration, w, h, fr:[null | {l:[[x,y,vis]], w:[[x,y,z]]}] }.
 * Follows the largest person and sticks to them (does not jump to someone else on court).
 */
import { PoseLandmarker, FilesetResolver } from '../vendor/mediapipe/vision_bundle.mjs';
import { J } from './core.js';

const BASE = new URL('../vendor/mediapipe/', import.meta.url).href;
const r4 = (x) => Math.round(x * 1e4) / 1e4;
let lmP = null;

function landmarker() {
  lmP ??= (async () => {
    const fs = await FilesetResolver.forVisionTasks(BASE + 'wasm');
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: BASE + 'pose_landmarker_full.task', delegate },
      runningMode: 'IMAGE', numPoses: 3,
      minPoseDetectionConfidence: 0.3, minPosePresenceConfidence: 0.3, minTrackingConfidence: 0.3,
    });
    try { return await PoseLandmarker.createFromOptions(fs, opts('GPU')); }
    catch (e) { return PoseLandmarker.createFromOptions(fs, opts('CPU')); }
  })();
  return lmP;
}

function boxOf(lm) {
  let x0 = 1, x1 = 0, y0 = 1, y1 = 0;
  for (const j of J) { const p = lm[j]; if ((p.visibility ?? 1) < 0.3) continue; x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  if (x1 <= x0) return null;
  return { h: y1 - y0, cx: (lm[23].x + lm[24].x) / 2, cy: (lm[23].y + lm[24].y) / 2 };
}
const pack = (lm, w) => ({
  l: J.map((j) => [r4(lm[j].x), r4(lm[j].y), r4(lm[j].visibility ?? 1)]),
  w: J.map((j) => [r4(w[j].x), r4(w[j].y), r4(w[j].z)]),
});

function seek(v, t) {
  return new Promise((res) => {
    const done = () => { clearTimeout(to); res(); };
    const to = setTimeout(done, 3000);
    v.addEventListener('seeked', done, { once: true });
    v.currentTime = t;
  });
}

/** Track `file` (Blob URL). onP(fraction, etaSec). Cancel with signal.aborted. */
export async function trackVideo(url, { step = 0.06, onP, signal } = {}) {
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  await new Promise((res, rej) => {
    v.addEventListener('loadeddata', res, { once: true });
    v.addEventListener('error', () => rej(new Error('这个视频无法解码（换成 H.264 的 MP4/MOV 试试）')), { once: true });
  });
  const L = await landmarker();
  // downscale big frames (4K/1080p phone video) → faster and lighter on memory
  const W = v.videoWidth, H = v.videoHeight, k = Math.min(1, 720 / Math.max(W, H));
  const cv = document.createElement('canvas');
  cv.width = Math.round(W * k); cv.height = Math.round(H * k);
  const g = cv.getContext('2d', { willReadFrequently: false });
  const crop = document.createElement('canvas');
  crop.width = 384; crop.height = 384;
  const g2 = crop.getContext('2d');
  const n = Math.max(1, Math.floor(v.duration / step));
  const fr = new Array(n).fill(null);
  let last = null, miss = 0;
  const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    if (signal?.aborted) throw new Error('已取消');
    await seek(v, i * step);
    g.drawImage(v, 0, 0, cv.width, cv.height);
    let r = null;
    try { r = L.detect(cv); } catch (e) {}
    const cands = [];
    (r?.landmarks || []).forEach((lm, q) => { const b = boxOf(lm); if (b && r.worldLandmarks?.[q]) cands.push({ lm, w: r.worldLandmarks[q], b }); });
    // a small / far player is only a few dozen pixels for the model: also look at an upscaled crop around them
    if (last && last.h < 0.45) {
      const side = Math.min(1, last.h * 2.4), cw = side * (H / W), ch = side;
      const x = Math.max(0, Math.min(1 - cw, last.cx - cw / 2)), y = Math.max(0, Math.min(1 - ch, last.cy - ch / 2));
      g2.drawImage(v, x * W, y * H, cw * W, ch * H, 0, 0, 384, 384);
      let rc = null;
      try { rc = L.detect(crop); } catch (e) {}
      (rc?.landmarks || []).forEach((lm0, q) => {
        if (!rc.worldLandmarks?.[q]) return;
        const lm = lm0.map((p) => ({ ...p, x: x + p.x * cw, y: y + p.y * ch }));
        const b = boxOf(lm);
        if (b) cands.push({ lm, w: rc.worldLandmarks[q], b });
      });
    }
    let pick = null;
    if (cands.length) {
      if (!last) pick = cands.sort((a, b) => b.b.h - a.b.h)[0];
      else {
        let bd = Infinity;
        for (const c of cands) {
          const d = Math.hypot(c.b.cx - last.cx, c.b.cy - last.cy) / Math.max(0.05, last.h) + Math.abs(Math.log(c.b.h / last.h));
          if (d < bd) { bd = d; pick = c; }
        }
        if (bd > 1.6) pick = null;
      }
    }
    if (pick) { fr[i] = pack(pick.lm, pick.w); last = pick.b; miss = 0; }
    else if (last && ++miss > Math.round(3 / step)) { last = { ...last, h: last.h * 1.5 }; miss = 0; }
    if (i % 8 === 0) {
      const el = (performance.now() - t0) / 1000, f = (i + 1) / n;
      onP?.(f, el / f - el);
      await new Promise((r2) => setTimeout(r2)); // let the UI breathe
    }
  }
  onP?.(1, 0);
  const out = { step, n, duration: v.duration, w: W, h: H, fr };
  v.removeAttribute('src'); v.load();
  return out;
}
