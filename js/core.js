/**
 * Pure analysis core (no DOM / MediaPipe imports) — runs in browser and Node.
 * Input "track": { step, n, duration, w, h, fr:[ null | {l:[[x,y,vis]...], w:[[x,y,z]...]} ] }
 * with joints ordered as J.
 */
export const J = [0, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
export const S = Object.fromEntries(J.map((j, i) => [j, i]));
export const CORE_VERSION = 9;

const interp = (arr) => {
  const out = arr.slice(), idx = [];
  arr.forEach((v, i) => v != null && isFinite(v) && idx.push(i));
  if (!idx.length) return arr.map(() => null);
  let k = 0;
  for (let i = 0; i < out.length; i++) {
    if (out[i] != null && isFinite(out[i])) continue;
    while (k < idx.length && idx[k] < i) k++;
    const b = idx[k], a = idx[k - 1];
    out[i] = a == null ? arr[b] : b == null ? arr[a] : arr[a] + ((arr[b] - arr[a]) * (i - a)) / (b - a);
  }
  return out;
};
const smooth = (arr, k = 1) => arr.map((_, i) => { let s = 0, n = 0; for (let j = i - k; j <= i + k; j++) if (arr[j] != null) { s += arr[j]; n++; } return n ? s / n : null; });
/** Median-of-3: drops single-frame pose glitches that would otherwise look like a very fast swing. */
const median3 = (arr) => arr.map((v, i) => {
  const w = [arr[i - 1], arr[i], arr[i + 1]].filter((x) => x != null).sort((a, b) => a - b);
  return w.length ? w[w.length >> 1] : v;
});

export const STROKE_NAMES = { serve: '发球', forehand: '正手', backhand: '反手', unknown: '其他' };
export const strokeName = (s) => STROKE_NAMES[s] || s;

/* ---------- 2D helpers (image space, x scaled by aspect) ---------- */
function frame2D(track, f) {
  const a = track.w / track.h;
  return f.l.map((p) => [p[0] * a, p[1], p[2]]);
}
const M = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
const D = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

/** Wrist speed per frame (each wrist), normalised by torso length, relative to hip centre. */
function wristSpeeds(track) {
  const { fr, step } = track;
  const F = fr.map((f) => (f ? frame2D(track, f) : null));
  const torso = interp(F.map((p) => (p ? D(M(p[S[11]], p[S[12]]), M(p[S[23]], p[S[24]])) || null : null)));
  const rel = (j) => F.map((p) => { if (!p) return null; const h = M(p[S[23]], p[S[24]]); return [p[S[j]][0] - h[0], p[S[j]][1] - h[1]]; });
  const sp = (arr) => {
    const x = interp(arr.map((q) => q?.[0])), y = interp(arr.map((q) => q?.[1]));
    return x.map((_, i) => (i === 0 || x[i] == null ? 0 : Math.hypot(x[i] - x[i - 1], y[i] - y[i - 1]) / (torso[i] || 1) / step));
  };
  const ok = F.map(Boolean);
  const L = smooth(sp(rel(15))), R = smooth(sp(rel(16)));
  return { L: L.map((v, i) => (ok[i] ? v : 0)), R: R.map((v, i) => (ok[i] ? v : 0)), torso };
}

function findPeaks(s, step, minGap) {
  const pos = s.filter((x) => x > 0).sort((a, b) => a - b);
  if (!pos.length) return [];
  const med = pos[Math.floor(pos.length / 2)], p90 = pos[Math.floor(pos.length * 0.9)];
  const thr = Math.max(med * 2.5, p90 * 0.8);
  const R = Math.max(1, Math.round(minGap / 2 / step));
  const out = [];
  for (let i = 1; i < s.length - 1; i++) {
    if (s[i] < thr) continue;
    let ok = true;
    for (let j = Math.max(0, i - R); j <= Math.min(s.length - 1, i + R); j++) if (s[j] > s[i]) { ok = false; break; }
    if (!ok || (out.length && i - out[out.length - 1].i < R * 2)) continue;
    let a = i, b = i;
    while (a > 0 && s[a] > s[i] / 2) a--;
    while (b < s.length - 1 && s[b] > s[i] / 2) b++;
    out.push({ i, peak: s[i], fwhm: (b - a) * step });
  }
  return out;
}

export function estimateSlowmo(peaks, step = 0.04) {
  const fw = peaks.map((p) => p.fwhm).sort((a, b) => a - b);
  if (!fw.length) return 1;
  // the FWHM can't be measured below ~2 samples: with coarse sampling a real-speed swing looks "slow"
  const floor = 2.2 * step;
  const raw = Math.max(0, fw[Math.floor(fw.length / 2)] - floor * 0.5) / 0.14;
  if (raw < 1.6 || fw[Math.floor(fw.length / 2)] <= floor * 1.6) return 1;
  return [1, 2, 3, 4, 6, 8, 12, 16].reduce((b, o) => (Math.abs(Math.log(o / raw)) < Math.abs(Math.log(b / raw)) ? o : b), 1);
}
/**
 * Real-time phone/camera footage of a long session is never slow-motion. Fixed-rate recordings
 * (≥ 25 fps, long, many swings) → assume 1× unless explicitly told otherwise.
 */
function plausibleSlowmo(track, peaks, est) {
  if (est <= 1) return 1;
  if (track.duration > 300 && peaks.length > 30) return 1; // a 5+ minute session full of swings is real time
  // Phone/camera slow-mo clips are short highlight files. A minute-plus practice or match clip is real
  // time even when its swings look "wide" (walking, waiting and bounces drag the estimate up), so only
  // short clips are allowed to be slow motion — and only when clearly ≥ 3×.
  if (track.duration >= 90) return 1;
  return est >= 3 ? est : 1;
}

/* ---------- swing descriptor: normalised 2D pose sequence ---------- */
const DJ = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const SWAPJ = { 11: 12, 12: 11, 13: 14, 14: 13, 15: 16, 16: 15, 23: 24, 24: 23, 25: 26, 26: 25, 27: 28, 28: 27, 0: 0 };
export const WIN = [-0.8, 0.4]; // real seconds around the wrist-speed peak
export const NS = 24;

/** Pose at fractional frame index (linear interp, null if neighbours missing). */
function poseAt(track, F, x) {
  const i = Math.floor(x), t = x - i;
  const a = F[i], b = F[i + 1] ?? a;
  if (!a || !b) return a || b || null;
  return a.map((p, k) => [p[0] + (b[k][0] - p[0]) * t, p[1] + (b[k][1] - p[1]) * t, Math.min(p[2], b[k][2])]);
}

/**
 * Sequence of NS normalised poses (righty-normalised: left-handers mirrored).
 * Returns { seq: [[x,y]*DJ]*NS (nulls allowed), times }.
 */
export function swingSeq(track, tPeak, slowmo, hand, scale = 1) {
  const F = track._F || (track._F = track.fr.map((f) => (f ? frame2D(track, f) : null)));
  const span = (WIN[1] - WIN[0]) * slowmo * scale;
  const t0 = tPeak + WIN[0] * slowmo * scale;
  const seq = [], times = [];
  // torso length median over window for stable scale
  const tl = [];
  for (let k = 0; k < NS; k++) {
    const t = t0 + (span * k) / (NS - 1);
    times.push(t);
    const x = t / track.step;
    const p = x < 0 || x > F.length - 1 ? null : poseAt(track, F, x);
    seq.push(p);
    if (p) tl.push(D(M(p[S[11]], p[S[12]]), M(p[S[23]], p[S[24]])));
  }
  tl.sort((a, b) => a - b);
  const T = tl[Math.floor(tl.length / 2)] || 1;
  const flip = hand === 'L';
  const out = seq.map((p) => {
    if (!p) return null;
    const h = M(p[S[23]], p[S[24]]);
    return DJ.map((j) => {
      const q = p[S[flip ? SWAPJ[j] : j]];
      return [((flip ? -1 : 1) * (q[0] - h[0])) / T, (q[1] - h[1]) / T];
    });
  });
  return { seq: out, times, valid: out.filter(Boolean).length / NS };
}

function frameDist(a, b) {
  if (!a || !b) return 1.2;
  let s = 0;
  for (let k = 0; k < a.length; k++) s += Math.hypot(a[k][0] - b[k][0], a[k][1] - b[k][1]);
  return s / a.length;
}

/** DTW distance with Sakoe–Chiba band; returns {d, path}. */
export function dtw(A, B, band = 6) {
  const n = A.length, m = B.length, INF = 1e9;
  const C = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(INF));
  C[0][0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = Math.max(1, i - band); j <= Math.min(m, i + band); j++) {
      const c = frameDist(A[i - 1], B[j - 1]);
      C[i][j] = c + Math.min(C[i - 1][j] + 0.02, C[i][j - 1] + 0.02, C[i - 1][j - 1]);
    }
  }
  const path = [];
  let i = n, j = m;
  while (i > 0 && j > 0) {
    path.push([i - 1, j - 1]);
    const a = C[i - 1][j - 1], b = C[i - 1][j], c = C[i][j - 1];
    if (a <= b && a <= c) { i--; j--; } else if (b <= c) i--; else j--;
  }
  path.reverse();
  return { d: C[n][m] / path.length, path };
}

/* ---------- stroke classification on the normalised (righty) sequence ---------- */
/** Racket wrist height above the nose, in torso units. Serves are the only stroke clearly above 0. */
const SERVE_ABOVE = 0.45;
function racketAbove(track, i, hand) {
  const f = track.fr[i];
  if (!f) return null;
  const rw = hand === 'R' ? 16 : 15;
  const w = (j) => f.w[S[j]];
  const mid3 = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const sc = mid3(w(11), w(12)), hc = mid3(w(23), w(24));
  const torso = Math.hypot(sc[0] - hc[0], sc[1] - hc[1], sc[2] - hc[2]) || 0.5;
  return (w(0)[1] - w(rw)[1]) / torso;
}

/**
 * In the righty-normalised frame the racket wrist is joint 16 (index 6 in DJ), the other 15 (5).
 * Uses world coords for side (forehand/backhand) because image x depends on camera side.
 */
function classify(track, ip, slowmo, hand, view) {
  const fr = track.fr, step = track.step;
  const rw = hand === 'R' ? 16 : 15, ow = hand === 'R' ? 15 : 16, rh = hand === 'R' ? 24 : 23, oh = hand === 'R' ? 23 : 24;
  const Wd = (f, j) => f.w[S[j]];
  const rng = (a, b) => { const o = []; for (let i = ip + Math.round((a * slowmo) / step); i <= ip + Math.round((b * slowmo) / step); i++) if (fr[i]) o.push(fr[i]); return o; };
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const mid3 = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const torso = (f) => len(sub(mid3(Wd(f, 11), Wd(f, 12)), mid3(Wd(f, 23), Wd(f, 24)))) || 0.5;
  /**
   * Serve: the racket wrist rises clearly above the head. The highest point comes a little BEFORE the
   * wrist-speed peak (trophy position → contact), so look back further than forward — with a narrow
   * window a serve whose contact peak sits 0.5 s after the trophy position was read as a backhand.
   */
  const aboveAt = (a, b) => {
    let v = -9;
    for (const f of rng(a, b)) v = Math.max(v, (Wd(f, 0)[1] - Wd(f, rw)[1]) / torso(f));
    return v;
  };
  const above = aboveAt(-0.9, 0.25);
  /**
   * Lateral position of the racket wrist, in the body frame: + = the player's dominant side.
   * Only the HORIZONTAL part of the hip axis is used — including the vertical component made every
   * projection positive (the wrist is always above the hips), which pushed backhands to "forehand".
   */
  const lat = (f) => {
    const r = Wd(f, rh), l = Wd(f, oh);
    let ax = [r[0] - l[0], r[2] - l[2]];
    const n = Math.hypot(ax[0], ax[1]) || 1;
    ax = [ax[0] / n, ax[1] / n];
    const hc = mid3(Wd(f, 23), Wd(f, 24)), w = Wd(f, rw);
    return ((w[0] - hc[0]) * ax[0] + (w[2] - hc[2]) * ax[1]) / torso(f);
  };
  const mean = (a) => (a.length ? a.reduce((p, q) => p + q, 0) / a.length : null);
  // backswing: racket on the dominant side (forehand) or across the body (backhand)
  const latBack = mean(rng(-0.55, -0.2).map(lat));
  const latEarly = mean(rng(-0.8, -0.5).map(lat));
  const latFollow = mean(rng(0.05, 0.35).map(lat));
  const latM = latBack == null ? 0 : latBack;
  const near = rng(-0.25, 0).map((f) => len(sub(Wd(f, rw), Wd(f, ow))) / torso(f));
  const twoHand = mean(near) ?? 9;
  let stroke, conf;
  if (above > SERVE_ABOVE) {
    stroke = 'serve';
    // A serve is unambiguous once the racket is above the head; the old formula (0.5 + above − 0.55)
    // gave every serve ~0.5, which pushed most of them into the "不确定" bucket.
    conf = Math.min(1, 0.62 + (above - SERVE_ABOVE) * 1.6);
  } else {
    // average of two backswing windows (more stable than either alone); the racket-side wrist is on the
    // dominant side for a forehand and has crossed the body for a backhand.
    const parts = [latBack, latEarly].filter((x) => x != null);
    const score3d = parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : 0;
    // weak tie-breaker: follow-through side (forehand finishes across the body → lateral drops)
    const dirBias = latFollow != null && latBack != null ? (latFollow - latBack) * 0.15 : 0;
    let sc = score3d - dirBias;
    // From behind / behind-side the 2D image is far more reliable than the estimated 3D depth:
    // righty seen from behind → racket side = image right; a backhand backswing crosses to image-left.
    const behind = view === '背后' || view === '侧后';
    const front = view === '正面' || view === '侧前';
    // behind: the 2D cue is clearly better than the estimated depth, so it decides.
    // facing the camera: keep the 3D cue (validated better on forehand footage) but cross-check with the
    // mirrored 2D cue; if they disagree the label is only a guess and gets flagged.
    const img = behind ? imageSide(track, ip, slowmo, hand, false) : null;
    if (img != null) sc = img;
    stroke = sc >= 0 ? 'forehand' : 'backhand';
    conf = Math.min(1, Math.abs(sc) / 0.4);
    if (front) {
      const v = imageSide(track, ip, slowmo, hand, true);
      if (v != null && Math.sign(v) !== Math.sign(sc) && Math.abs(sc) > 0.1) conf = Math.min(conf, 0.3);
    }
    // cues disagree (or the camera is edge-on) → say so, so the label can be checked by hand
    if (img != null && Math.sign(img) !== Math.sign(score3d) && Math.abs(score3d) > 0.12) conf = Math.min(conf, 0.35);
    if (view === '侧面') conf = Math.min(conf, 0.35);
  }
  return { stroke, conf: +conf.toFixed(2), f: { above: +above.toFixed(2), latM: +latM.toFixed(2), twoHand: +twoHand.toFixed(2), latFollow: latFollow == null ? null : +latFollow.toFixed(2) } };
}

/**
 * Back-view cue in IMAGE space: furthest lateral excursion of the racket wrist during the backswing,
 * relative to the hip centre in torso units, signed so + = racket side (image-right for a righty seen from behind).
 */
function imageSide(track, ip, slowmo, hand, mirror) {
  const fr = track.fr, step = track.step, asp = track.w / track.h;
  const rw = hand === 'R' ? 16 : 15;
  // from behind, a righty's racket side is image-right; from the front it is image-left
  const sgn = (hand === 'R' ? 1 : -1) * (mirror ? -1 : 1);
  let mn = 9, mx = -9, n = 0;
  for (let i = ip + Math.round((-0.7 * slowmo) / step); i <= ip + Math.round((-0.1 * slowmo) / step); i++) {
    const f = fr[i];
    if (!f) continue;
    const L = (j) => [f.l[S[j]][0] * asp, f.l[S[j]][1]];
    const hc = [(L(23)[0] + L(24)[0]) / 2, (L(23)[1] + L(24)[1]) / 2];
    const torso = Math.hypot((L(11)[0] + L(12)[0]) / 2 - hc[0], (L(11)[1] + L(12)[1]) / 2 - hc[1]) || 0.1;
    const v = (sgn * (L(rw)[0] - hc[0])) / torso;
    mn = Math.min(mn, v); mx = Math.max(mx, v); n++;
  }
  if (n < 3) return null;
  return Math.abs(mx) >= Math.abs(mn) ? mx : mn;
}

/** Lateral displacement of racket wrist from backswing to follow-through, in the body frame at contact. */
function swingDir(track, ip, slowmo, hand, Wd, sub) {
  const fr = track.fr, step = track.step;
  const at = (dt) => fr[ip + Math.round((dt * slowmo) / step)];
  const c = at(0);
  if (!c) return null;
  const rw = hand === 'R' ? 16 : 15, rh = hand === 'R' ? 24 : 23, oh = hand === 'R' ? 23 : 24, rs = hand === 'R' ? 12 : 11, os = hand === 'R' ? 11 : 12;
  let ax = [Wd(c, rh)[0] - Wd(c, oh)[0] + Wd(c, rs)[0] - Wd(c, os)[0], 0, Wd(c, rh)[2] - Wd(c, oh)[2] + Wd(c, rs)[2] - Wd(c, os)[2]];
  const L = Math.hypot(...ax) || 1; ax = ax.map((x) => x / L);
  const side = (f) => { const h = [(Wd(f, 23)[0] + Wd(f, 24)[0]) / 2, (Wd(f, 23)[1] + Wd(f, 24)[1]) / 2, (Wd(f, 23)[2] + Wd(f, 24)[2]) / 2]; const d = sub(Wd(f, rw), h); return d[0] * ax[0] + d[2] * ax[2]; };
  const pre = [], post = [];
  for (let dt = -0.45; dt <= -0.15; dt += 0.05) { const f = at(dt); if (f) pre.push(side(f)); }
  for (let dt = 0.1; dt <= 0.35; dt += 0.05) { const f = at(dt); if (f) post.push(side(f)); }
  if (pre.length < 2 || post.length < 2) return null;
  const m = (a) => a.reduce((p, q) => p + q, 0) / a.length;
  return m(post) - m(pre);
}

/* ---------- camera viewpoint ---------- */
/**
 * Hip-line yaw in camera coords (deg), righty-normalised.
 * 0 = player's back to camera (背后), ±180 = facing camera (正面), ±90 = side-on (侧面).
 */
function hipYaw(f, hand) {
  const w = f.w;
  const hx = w[S[24]][0] - w[S[23]][0], hz = w[S[24]][2] - w[S[23]][2];
  const sx = w[S[12]][0] - w[S[11]][0], sz = w[S[12]][2] - w[S[11]][2];
  let a = (Math.atan2(hz + sz, hx + sx) * 180) / Math.PI;
  return hand === 'L' ? -a : a;
}
const YN = 8;
export function yawSeq(track, tPeak, slowmo, hand) {
  const out = [];
  for (let k = 0; k < YN; k++) {
    const t = tPeak + (WIN[0] + ((WIN[1] - WIN[0]) * k) / (YN - 1)) * slowmo;
    const f = track.fr[Math.round(t / track.step)];
    out.push(f ? Math.round(hipYaw(f, hand)) : null);
  }
  const v = out.filter((x) => x != null);
  const s = v.reduce((a, d) => a + Math.sin((d * Math.PI) / 180), 0), c = v.reduce((a, d) => a + Math.cos((d * Math.PI) / 180), 0);
  return { yaw: out, mean: v.length ? Math.round((Math.atan2(s, c) * 180) / Math.PI) : null };
}
export function viewOf(y) {
  if (y == null) return '未知';
  const a = Math.abs(y);
  if (a < 40) return '背后';
  if (a > 140) return '正面';
  if (a < 70) return '侧后';
  if (a > 110) return '侧前';
  return '侧面';
}
export function yawDist(a, b) {
  let s = 0, n = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] == null || b[i] == null) continue;
    s += Math.abs(((a[i] - b[i] + 540) % 360) - 180); n++;
  }
  return n ? s / n : 90;
}

/**
 * Rank pro swings for a user swing.
 * pros: [{ id, track, analysis }]. Returns sorted [{id, swing, d, pose, view, scale, map}]
 */
export function rankMatches(uTrack, uA, uSwing, pros, { stroke, topK = 5, lambda = 0.45 } = {}) {
  const want = stroke || uSwing.stroke;
  const cand = [];
  for (const p of pros) for (const ps of p.analysis.swings) {
    if (want && want !== 'unknown' && ps.stroke !== want) continue;
    // cheap pre-filter on viewpoint
    const yd = yawDist(uSwing.yaw, ps.yaw);
    cand.push({ p, ps, yd });
  }
  cand.sort((a, b) => a.yd - b.yd);
  const out = [];
  for (const c of cand.slice(0, 40)) {
    const r = compareSwings(uTrack, uSwing, uA, c.p.track, c.ps, c.p.analysis);
    if (!r) continue;
    // small preference for clearer (larger) footage
    const size = c.p.size || 0.5;
    const d = r.d + lambda * (c.yd / 180) + 0.08 * Math.max(0, 0.5 - size);
    out.push({ id: c.p.id, swing: c.ps, d, pose: r.d, viewDiff: Math.round(c.yd), scale: r.scale, map: fitTimeMap(r) });
  }
  out.sort((a, b) => a.d - b.d);
  // keep diversity: max 2 per clip in the top list
  const per = {}, res = [];
  for (const o of out) { if ((per[o.id] = (per[o.id] || 0) + 1) <= 2) res.push(o); if (res.length >= topK) break; }
  return res;
}

/**
 * Full analysis. opts: { hand:'R'|'L', slowmo?:number, strokeHint?:'forehand'|... }
 */
export function analyzeTrack(track, opts = {}) {
  const hand = opts.hand || 'R';
  const sp = wristSpeeds(track);
  const racket = hand === 'R' ? sp.R : sp.L;
  const sig = racket;
  let peaks = findPeaks(sig, track.step, 1.0);
  const slowmo = opts.slowmo || plausibleSlowmo(track, peaks, estimateSlowmo(peaks, track.step));
  if (slowmo > 1) peaks = findPeaks(sig, track.step, Math.min(4, 0.9 * slowmo));
  // drop weak peaks (bounces, walking)
  const top = peaks.map((p) => p.peak).sort((a, b) => b - a);
  const ref = top[Math.floor(top.length * 0.25)] || 0;
  peaks = peaks.filter((p) => p.peak >= ref * 0.45);
  const make = (p) => {
    const t = +(p.i * track.step).toFixed(3);
    const y = yawSeq(track, t, slowmo, hand);
    const view = viewOf(y.mean);
    const c = classify(track, p.i, slowmo, hand, view);
    const d = swingSeq(track, t, slowmo, hand);
    return { t, peak: +p.peak.toFixed(2), ...c, valid: +d.valid.toFixed(2), yaw: y.yaw, view };
  };
  const built = peaks.map(make);
  let swings = built.filter((s) => s.valid >= 0.6);
  /**
   * A very fast swing (typically a serve) can make the pose jump for a frame, producing a spike far above
   * any real stroke. That spike wins the "one peak per swing" gap and is then thrown out for being
   * inconsistent — taking the real hit with it, so the stroke simply disappears. Look just beside every
   * discarded spike for the genuine peak that it suppressed and put that back.
   */
  const taken = new Set(swings.map((s) => s.t));
  for (const bad of built.filter((s) => s.valid < 0.6)) {
    if (bad.peak < ref * 1.2) continue;
    const lo = bad.t - 1.1, hi = bad.t + 1.1;
    let best = null;
    for (let i = Math.max(0, Math.round(lo / track.step)); i <= Math.min(track.fr.length - 1, Math.round(hi / track.step)); i++) {
      if ((i * track.step) === bad.t) continue;
      const t = +(i * track.step).toFixed(3);
      if (taken.has(t)) continue;
      const v = sig[i];
      if (v == null || v < bad.peak * 0.25) continue;
      if (!best || v > sig[Math.round(best.t / track.step)]) best = { t, i };
    }
    if (!best) continue;
    const cand = make({ i: best.i, peak: sig[best.i] });
    if (cand.valid < 0.6) continue;
    swings.push(cand);
    taken.add(cand.t);
  }
  swings.sort((a, b) => a.t - b.t);
  return { coreVersion: CORE_VERSION, hand, slowmo, swings: tidySwings(track, swings, hand, slowmo), detectRate: +(track.fr.filter(Boolean).length / track.fr.length).toFixed(2) };
}

/**
 * Clean up the raw peak list.
 *
 * A serve is TWO wrist-speed peaks — the ball toss and the hit — and only one of them is the serve, so the
 * toss used to show up as an extra forehand. Also, a racket moving fast enough to blur can leave the pose
 * jumping between frames, which makes the follow-through look like a second serve.
 *
 *  · drop a duplicate serve that sits within 1.6 s of another one (keep the harder hit)
 *  · drop the toss: a weak, low swing right before a serve belongs to that serve
 */
function tidySwings(track, swings, hand, slowmo) {
  if (!swings.length) return swings;
  void track; void hand; void slowmo;
  const sorted = [...swings].sort((a, b) => a.t - b.t);
  // 1) one serve per motion
  const dedup = [];
  for (const s of sorted) {
    const last = dedup[dedup.length - 1];
    if (last && s.stroke === 'serve' && last.stroke === 'serve' && s.t - last.t < 1.6) {
      if (s.peak > last.peak) dedup[dedup.length - 1] = s; // keep the stronger (usually the contact)
      continue;
    }
    dedup.push(s);
  }
  // 2) the toss is not a stroke of its own
  const out = [];
  for (let i = 0; i < dedup.length; i++) {
    const a = dedup[i];
    if (a.stroke === 'serve') { out.push(a); continue; }
    const next = dedup.slice(i + 1).find((s) => s.t - a.t <= 2.4);
    const isToss = next && next.stroke === 'serve' && a.peak < next.peak * 0.65 && (a.f?.above ?? 0) < SERVE_ABOVE;
    if (!isToss) out.push(a);
  }
  return out;
}

/**
 * Compare user swing to a candidate pro swing. Tries several pro time scales
 * (handles slow-motion estimation errors). Returns best {d, scale, path, proSeqTimes, userSeqTimes}.
 */
export function compareSwings(uTrack, uSwing, uMeta, pTrack, pSwing, pMeta) {
  const u = swingSeq(uTrack, uSwing.t, uMeta.slowmo, uMeta.hand);
  let best = null;
  for (const sc of [0.67, 1, 1.5]) {
    const p = swingSeq(pTrack, pSwing.t, pMeta.slowmo, pMeta.hand, sc);
    if (p.valid < 0.5) continue;
    const r = dtw(u.seq, p.seq);
    if (!best || r.d < best.d) best = { d: r.d, scale: sc, path: r.path, uTimes: u.times, pTimes: p.times };
  }
  return best;
}

/** From a DTW path, fit a linear map pro_t = a + b*user_t (robust least squares). */
export function fitTimeMap(best) {
  const pts = best.path.map(([i, j]) => [best.uTimes[i], best.pTimes[j]]);
  const n = pts.length, mx = pts.reduce((s, p) => s + p[0], 0) / n, my = pts.reduce((s, p) => s + p[1], 0) / n;
  let sxy = 0, sxx = 0;
  pts.forEach(([x, y]) => { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; });
  const b = sxx ? sxy / sxx : 1;
  return { a: my - b * mx, b };
}

/**
 * High-resolution motion-sync warp for a chosen pair.
 * Uses a wider window and denser sampling than matching, then anchors contacts.
 */
export function syncWarp(uTrack, uSwing, uMeta, pTrack, pSwing, pMeta, scale = 1) {
  const N = 48, before = 1.4, after = 0.6;
  const seqAt = (track, t, slowmo, hand, sc) => swingSeqN(track, t, slowmo * sc, hand, -before, after, N);
  const u = seqAt(uTrack, uSwing.t, uMeta.slowmo, uMeta.hand, 1);
  const p = seqAt(pTrack, pSwing.t, pMeta.slowmo, pMeta.hand, scale);
  const r = dtw(u.seq, p.seq, 12);
  const best = { path: r.path, uTimes: u.times, pTimes: p.times };
  return { warp: buildWarp(best, uSwing.t, pSwing.t, (pMeta.slowmo * scale) / uMeta.slowmo), d: r.d };
}

/** Like swingSeq but with explicit window (real seconds) and sample count. */
function swingSeqN(track, tPeak, slowmo, hand, w0, w1, n) {
  const F = track._F || (track._F = track.fr.map((f) => (f ? frame2D(track, f) : null)));
  const seq = [], times = [], tl = [];
  for (let k = 0; k < n; k++) {
    const t = tPeak + (w0 + ((w1 - w0) * k) / (n - 1)) * slowmo;
    times.push(t);
    const x = t / track.step;
    const q = x < 0 || x > F.length - 1 ? null : poseAt(track, F, x);
    seq.push(q);
    if (q) tl.push(D(M(q[S[11]], q[S[12]]), M(q[S[23]], q[S[24]])));
  }
  tl.sort((a, b) => a - b);
  const T = tl[Math.floor(tl.length / 2)] || 1, flip = hand === 'L';
  return {
    times,
    seq: seq.map((q) => (q ? DJ.map((j) => { const h = M(q[S[23]], q[S[24]]); const z = q[S[flip ? SWAPJ[j] : j]]; return [((flip ? -1 : 1) * (z[0] - h[0])) / T, (z[1] - h[1]) / T]; }) : null)),
  };
}

/* ---------- time warp (phase-by-phase sync) ---------- */
/** Piecewise-linear evaluation with linear extrapolation using `slope` beyond the knots. */
export function evalWarp(w, x) {
  const { u, p } = w, n = u.length;
  if (x <= u[0]) return p[0] + (x - u[0]) * w.slope;
  if (x >= u[n - 1]) return p[n - 1] + (x - u[n - 1]) * w.slope;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (u[m] <= x) lo = m; else hi = m; }
  return p[lo] + ((p[hi] - p[lo]) * (x - u[lo])) / (u[hi] - u[lo] || 1);
}

/**
 * Build a monotone user-video-time → pro-video-time warp from a DTW result,
 * anchored so that the user's contact maps exactly onto the pro contact.
 * realRatio = proSlowmo / userSlowmo (slope when both run in real time).
 */
export function buildWarp(best, uC, pC, realRatio) {
  const n = best.uTimes.length;
  const acc = Array.from({ length: n }, () => []);
  for (const [i, j] of best.path) acc[i].push(best.pTimes[j]);
  let p = acc.map((a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null));
  p = p.map((_, i) => { let s = 0, c = 0; for (let k = i - 1; k <= i + 1; k++) if (p[k] != null) { s += p[k]; c++; } return c ? s / c : null; });
  const u = best.uTimes.slice();
  // anchor contact with a tent-shaped correction
  const tmp = { u, p, slope: realRatio };
  const d = pC - evalWarp(tmp, uC);
  const span = u[n - 1] - u[0];
  p = p.map((x, i) => x + d * Math.max(0, 1 - Math.abs(u[i] - uC) / (span * 0.6)));
  // monotone with bounded local slope (0.3x … 3.5x of real-time ratio)
  const lo = 0.3 * realRatio, hi = 3.5 * realRatio;
  for (let i = 1; i < n; i++) {
    const du = u[i] - u[i - 1];
    p[i] = Math.min(Math.max(p[i], p[i - 1] + du * lo), p[i - 1] + du * hi);
  }
  return { u, p, slope: realRatio };
}

/* ---------- typical swing picker ---------- */
/**
 * Pick representative swings per stroke type.
 * Score = clarity (pose valid, confidence, player size) + "typicality"
 * (DTW distance to the stroke's medoid pose sequence, i.e. not an outlier),
 * with time spread so picks come from different parts of the video.
 * opts.hits: optional sorted audio-hit times; swings near a hit are preferred (real ball strikes).
 * Returns { forehand: [{swing, score, typical, clarity}], backhand: [...], serve: [...] }
 */
export function pickTypical(track, A, { perStroke = 6, hits = null } = {}) {
  const near = (t) => {
    if (!hits || !hits.length) return 0;
    let lo = 0, hi = hits.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (hits[m] < t) lo = m + 1; else hi = m; }
    return Math.min(Math.abs(hits[lo] - t), Math.abs((hits[lo - 1] ?? -1e9) - t));
  };
  const sizeAt = (t) => {
    const f = track.fr[Math.round(t / track.step)];
    if (!f) return 0;
    let y0 = 1, y1 = 0;
    for (const p of f.l) { if (p[2] < 0.3) continue; y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    return Math.max(0, y1 - y0);
  };
  const out = {};
  for (const st of ['forehand', 'backhand', 'serve']) {
    let cand = A.swings.filter((s) => s.stroke === st && s.valid >= 0.8);
    // prefer confidently-classified swings (both forehand/backhand cues agree)
    const confident = cand.filter((s) => s.conf >= 0.6);
    if (confident.length >= 3) cand = confident;
    if (hits && hits.length) { const withHit = cand.filter((s) => near(s.t) < 0.4); if (withHit.length >= 3) cand = withHit; }
    if (!cand.length) { out[st] = []; continue; }
    // limit work on very long videos: keep the clearest 60
    cand = cand.map((s) => ({ s, size: sizeAt(s.t) })).sort((a, b) => b.s.conf * b.size - a.s.conf * a.size).slice(0, 60);
    const seqs = cand.map((c) => swingSeq(track, c.s.t, A.slowmo, A.hand).seq);
    // medoid: swing with the smallest mean DTW distance to a sample of others
    const n = seqs.length, K = Math.min(n, 20);
    const sample = [...Array(n).keys()].sort((a, b) => cand[b].s.conf - cand[a].s.conf).slice(0, K);
    const D = new Map();
    const dist = (i, j) => { const k = i < j ? i * n + j : j * n + i; if (!D.has(k)) D.set(k, i === j ? 0 : dtw(seqs[i], seqs[j], 4).d); return D.get(k); };
    let medoid = 0, best = Infinity;
    for (const i of sample) { let s = 0; for (const j of sample) s += dist(i, j); if (s < best) { best = s; medoid = i; } }
    const sizes = cand.map((c) => c.size).sort((a, b) => a - b), sMed = sizes[Math.floor(sizes.length / 2)] || 0.3;
    const scored = cand.map((c, i) => {
      const typ = Math.max(0, 1 - dist(i, medoid) / 0.6);               // 1 = very typical
      const clarity = Math.min(1, c.size / Math.max(0.2, sMed)) * 0.5 + c.s.conf * 0.3 + c.s.valid * 0.2;
      return { swing: c.s, typical: +typ.toFixed(2), clarity: +clarity.toFixed(2), size: +c.size.toFixed(2), score: typ * 0.6 + clarity * 0.4 };
    }).sort((a, b) => b.score - a.score);
    // spread in time; drop atypical outliers (likely misclassified or not a real stroke)
    const picked = [], minGap = Math.max(3, (track.duration || 60) / (perStroke * 4));
    for (const x of scored) {
      if (picked.length >= 2 && x.typical < 0.3) break;
      if (picked.every((p) => Math.abs(p.swing.t - x.swing.t) >= minGap)) picked.push(x);
      if (picked.length >= perStroke) break;
    }
    out[st] = picked;
  }
  return out;
}