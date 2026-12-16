/**
 * app.js — Tennis Mini: 对比 + 剪辑.
 *   1. 选视频 → 本机识别挥拍（只做一次，之后存在手机/电脑上）
 *   2. 点一拍 → 自动配动作最像的职业选手，同步慢放 + 骨骼
 *   3. 「加入剪辑」把当前这段对比加进列表（各自速度）→ 导出成一个视频
 */
import { analyzeTrack, rankMatches, syncWarp, CORE_VERSION, STROKE_NAMES as SN } from './core.js';
import { trackVideo } from './track.js';
import * as PL from './player.js';
import * as DB from './store.js';
import { createRecorder } from './recorder.js';
import { openVideo, seekTo, holder } from './vid.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const app = { ses: null, swing: null, match: null, matches: [], filter: '', pros: null, clip: [], busy: false };
window.__app = app;

/* ---------------- ui helpers ---------------- */
let toastT;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms); }
function progress(f, text) {
  const el = $('#progress');
  if (f == null) { el.hidden = true; return; }
  el.hidden = false; $('#progressText').textContent = text || ''; $('#progressBar').style.width = `${Math.round(f * 100)}%`;
}
function show(view) { for (const v of ['home', 'work']) $('#' + v).hidden = v !== view; $('#backBtn').hidden = view === 'home'; }

/* ---------------- pro library ---------------- */
async function pros() {
  app.pros ??= (async () => {
    const list = (await (await fetch('pros/pros.json')).json()).clips;
    return Promise.all(list.map(async (c) => {
      const track = await (await fetch('pros/' + c.track)).json();
      const analysis = analyzeTrack(track, { hand: c.hand, slowmo: c.slowmo });
      analysis.swings = analysis.swings.filter((s) => (c.stroke === 'serve' ? s.stroke === 'serve' : s.stroke !== 'serve'));
      if (c.stroke !== 'serve') analysis.swings.forEach((s) => (s.stroke = c.stroke));
      return { ...c, track, analysis, url: 'pros/' + c.file };
    }));
  })();
  return app.pros;
}

/* ---------------- home ---------------- */
async function renderHome() {
  show('home');
  const list = (await DB.listMeta()).sort((a, b) => (b.at || 0) - (a.at || 0));
  const box = $('#recent');
  box.innerHTML = list.length ? '' : '<p class="muted">还没有视频。点上面的按钮选一段打球视频。</p>';
  for (const m of list) {
    const el = document.createElement('div');
    el.className = 'rcard';
    const c = {}; (m.analysis?.swings || []).forEach((s) => (c[s.stroke] = (c[s.stroke] || 0) + 1));
    el.innerHTML = `<div class="thumb" style="background-image:url(${m.thumb || ''})"><span>${fmt(m.duration || 0)}</span></div>
      <div class="rb"><b>${esc(m.name)}</b><div class="muted small">${['forehand', 'backhand', 'serve'].filter((k) => c[k]).map((k) => `${SN[k]} ${c[k]}`).join(' · ') || '未分析完'}</div></div>
      <button class="x" title="删除">✕</button>`;
    el.onclick = () => openSaved(m.id);
    el.querySelector('.x').onclick = async (e) => { e.stopPropagation(); if (!confirm(`删除「${m.name}」？`)) return; await DB.remove(m.id); renderHome(); };
    box.append(el);
  }
  const u = await DB.usage();
  $('#usage').textContent = u ? `已用 ${(u.usage / 1048576).toFixed(0)} MB` : '';
}
const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function openSaved(id) {
  const m = await DB.getMeta(id), blob = await DB.getVideo(id);
  if (!m) return toast('这个视频不在了，请重新选');
  if (!blob) {
    // analysis is kept even when the video copy isn't: re-pick the same file, no re-analysis needed
    toast(`请再选一次「${m.name}」（分析结果还在，不用重新识别）`, 4000);
    $('#file').click();
    return;
  }
  await openSession({ id, name: m.name, blob, meta: m });
}

/* ---------------- open / analyze ---------------- */
async function pickFile(file) {
  if (!file) return;
  if (app.busy) return toast('正在处理上一个视频');
  app.busy = true;
  try {
    progress(0.01, `读取视频…（${(file.size / 1048576).toFixed(0)} MB）`);
    const id = await withTimeout(DB.fingerprint(file), 30000, '读取视频超时。若视频在 iCloud 里，请先在「照片」里下载到手机再选。');
    const m = await DB.getMeta(id);
    // Start right away. Copying the video into the phone's storage happens in the background AFTER
    // the analysis: on iPhone, writing a few hundred MB into IndexedDB can stall for a long time
    // (or never finish), and it must never block the comparison.
    await openSession({ id, name: file.name, blob: file, meta: m });
    saveVideoLater(id, file);
  } catch (e) { console.error(e); toast('打开失败：' + e.message, 6000); renderHome(); }
  finally { app.busy = false; progress(null); }
}
const withTimeout = (p, ms, msg) => { let t; return Promise.race([p.finally(() => clearTimeout(t)), new Promise((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); })]); };

/** Keep a copy of the video so it reopens without picking it again. Best effort, never blocks. */
async function saveVideoLater(id, file) {
  try {
    if (await DB.getVideo(id)) return;
    const LIMIT = 600 * 1048576;
    if (file.size > LIMIT) { toast(`视频较大（${(file.size / 1048576).toFixed(0)} MB），不会存副本；下次需要重新选一次`, 5000); return; }
    DB.persist();
    await withTimeout(DB.putVideo(id, file), 120000, 'save timeout');
    const m = await DB.getMeta(id);
    if (m) { m.hasVideo = true; await DB.putMeta(m); }
  } catch (e) {
    console.warn('video not stored', e);
  }
}

async function openSession({ id, name, blob, meta }) {
  show('work');
  $('#title').textContent = name;
  $('#swings').innerHTML = '<p class="muted">准备中…</p>';
  $('#proName').textContent = '';
  if (app.ses?.url) URL.revokeObjectURL(app.ses.url);
  const url = URL.createObjectURL(blob);
  let m = meta || { id, name };
  if (!m.track) {
    const ac = new AbortController();
    app.abort = ac;
    $('#cancelBtn').hidden = false;
    m.track = await trackVideo(url, {
      signal: ac.signal,
      onP: (f, eta, stage) => progress(Math.max(0.02, f), stage || (`识别动作中 ${Math.round(f * 100)}%` + (eta > 3 ? ` · 约剩 ${eta > 90 ? Math.round(eta / 60) + ' 分钟' : Math.round(eta) + ' 秒'}` : '') + '（只做一次，请保持屏幕亮着）')),
    }).finally(() => { $('#cancelBtn').hidden = true; app.abort = null; });
    m.duration = m.track.duration;
    m.thumb = await thumbOf(url, m.track.duration * 0.3);
  }
  if (!m.analysis || m.analysis.coreVersion !== CORE_VERSION || (m.hand && m.analysis.hand !== m.hand)) {
    m.analysis = analyzeTrack(m.track, { hand: m.hand || 'R' });
  }
  m.at = Date.now();
  m.name = name;
  await DB.putMeta(m).catch(() => {});
  progress(null);
  app.ses = { id, name, url, m };
  app.swing = null; app.match = null; app.filter = '';
  $('#handSel').value = m.analysis.hand;
  renderSwings();
  const first = pickBest('forehand') || pickBest('backhand') || pickBest('serve');
  if (first) selectSwing(first);
  else $('#swings').insertAdjacentHTML('afterbegin', '<p class="warn">没有识别到挥拍：请确认画面里人物完整、清晰。</p>');
}

async function thumbOf(url, t) {
  const v = document.createElement('video');
  holder().append(v);
  try {
    await openVideo(v, url, { timeout: 8000 });
    await seekTo(v, Math.min(t, Math.max(0, v.duration - 0.1)), 4000);
    const c = document.createElement('canvas'); c.width = 240; c.height = 135;
    const g = c.getContext('2d'), s = Math.max(240 / v.videoWidth, 135 / v.videoHeight);
    g.drawImage(v, (240 - v.videoWidth * s) / 2, (135 - v.videoHeight * s) / 2, v.videoWidth * s, v.videoHeight * s);
    return c.toDataURL('image/jpeg', 0.7);
  } catch (e) { return ''; }
  finally { v.removeAttribute('src'); v.load(); v.remove(); }
}

/* ---------------- swings ---------------- */
const swingsOf = (st) => app.ses.m.analysis.swings.filter((s) => !st || s.stroke === st);
/** clearest swing of a stroke: confident, fully tracked, strong */
function pickBest(st) {
  const c = swingsOf(st).filter((s) => s.valid >= 0.8);
  return c.sort((a, b) => b.conf * 2 + b.peak / 10 - (a.conf * 2 + a.peak / 10))[0] || null;
}
function renderSwings() {
  const all = swingsOf('');
  const cnt = {}; all.forEach((s) => (cnt[s.stroke] = (cnt[s.stroke] || 0) + 1));
  $$('#filters button').forEach((b) => {
    const f = b.dataset.f;
    b.textContent = f ? `${SN[f]} ${cnt[f] || 0}` : `全部 ${all.length}`;
    b.classList.toggle('on', f === app.filter);
  });
  const box = $('#swings');
  box.innerHTML = '';
  for (const s of swingsOf(app.filter)) {
    const el = document.createElement('button');
    el.className = 'sw' + (app.swing === s ? ' on' : '') + (s.conf < 0.55 ? ' unsure' : '');
    el.innerHTML = `<span class="pill ${s.stroke}">${SN[s.stroke]}</span><span>${fmt(s.t)}</span>${s.conf < 0.55 ? '<i>?</i>' : ''}`;
    el.onclick = () => selectSwing(s);
    el.oncontextmenu = (e) => { e.preventDefault(); relabel(s); };
    let pressT; // long-press on phones = relabel
    el.ontouchstart = () => { pressT = setTimeout(() => { pressT = null; relabel(s); }, 600); };
    el.ontouchend = el.ontouchmove = () => clearTimeout(pressT);
    box.append(el);
  }
  if (!box.children.length) box.innerHTML = '<p class="muted">这一类没有识别到</p>';
}
async function relabel(s) {
  const order = ['forehand', 'backhand', 'serve'];
  const to = prompt(`这一拍（${fmt(s.t)}）其实是？输入：1 正手 / 2 反手 / 3 发球`, String(order.indexOf(s.stroke) + 1));
  const st = order[(+to || 0) - 1];
  if (!st || st === s.stroke) return;
  s.stroke = st; s.conf = 1; s.manual = true;
  await DB.putMeta(app.ses.m).catch(() => {});
  renderSwings();
  if (app.swing === s) selectSwing(s);
  toast(`已改为${SN[st]}`);
}

async function selectSwing(s) {
  app.swing = s;
  renderSwings();
  $('#proName').textContent = '在找动作最像的职业选手…';
  const lib = (await pros()).filter((p) => p.analysis.swings.some((x) => x.stroke === s.stroke));
  if (app.swing !== s) return;
  const A = app.ses.m.analysis;
  const res = rankMatches(app.ses.m.track, A, s, lib.map((p) => ({ id: p.id, track: p.track, analysis: p.analysis, size: 0.5 })), { topK: 4 });
  app.matches = res.map((r) => ({ ...r, pro: lib.find((p) => p.id === r.id), sim: Math.max(1, Math.min(99, Math.round(100 * (1 - (r.d - 0.15) / 0.8)))) }));
  renderAlts();
  if (app.matches[0]) await chooseMatch(app.matches[0]);
  else $('#proName').textContent = '没有同类的职业素材';
}
function renderAlts() {
  const box = $('#alts');
  box.innerHTML = '';
  for (const m of app.matches) {
    const b = document.createElement('button');
    b.className = 'alt' + (m === app.match ? ' on' : '');
    b.textContent = `${m.pro.player.split(' ')[0]} ${m.sim}`;
    b.onclick = () => chooseMatch(m);
    box.append(b);
  }
}
async function chooseMatch(m) {
  const s = app.swing, A = app.ses.m.analysis, p = m.pro;
  app.match = m;
  renderAlts();
  if (!m.warp) { try { m.warp = syncWarp(app.ses.m.track, s, A, p.track, m.swing, p.analysis, m.scale || 1).warp; } catch (e) { m.warp = null; } }
  $('#proName').textContent = `${p.player} · ${p.title} · 相似 ${m.sim}`;
  await PL.setPair({
    user: { url: app.ses.url, track: app.ses.m.track, t: s.t, slow: A.slowmo || 1, hand: A.hand },
    pro: { url: p.url, track: p.track, t: m.swing.t, slow: (p.analysis.slowmo || 1) * (m.scale || 1), hand: p.hand },
    warp: m.warp, stroke: s.stroke, autoplay: true,
    labels: { user: `我 · ${SN[s.stroke]} ${fmt(s.t)}`, pro: `${p.player.split(' ')[0]} · ${SN[s.stroke]}` },
  });
}

/* ---------------- transport ---------------- */
function onTick(P) {
  $('#playBtn').textContent = P.playing ? '❚❚' : '▶';
  if (!scrubbing) $('#scrub').value = Math.round(((P.rel + P.before) / (P.before + P.after)) * 1000);
  $('#phase').textContent = PL.phaseAt(P.rel) || '';
}
let scrubbing = false;

/* ---------------- clip list + export ---------------- */
function addClip() {
  if (!app.swing || !app.match) return toast('先点一拍，等职业选手出现');
  const speed = +$('#clipSpeed').value || 0.25;
  const serve = app.swing.stroke === 'serve';
  app.clip.push({ s: app.swing, m: app.match, a: serve ? -1.4 : -1.0, b: serve ? 0.6 : 0.5, speed });
  renderClip();
  toast(`已加入第 ${app.clip.length} 段（${speed}×）`);
}
function renderClip() {
  const box = $('#clipList');
  const total = app.clip.reduce((t, c) => t + (c.b - c.a) / c.speed, 0);
  $('#clipCount').textContent = app.clip.length ? `${app.clip.length} 段 · 约 ${total.toFixed(0)} 秒` : '';
  $('#exportBtn').disabled = !app.clip.length;
  box.innerHTML = app.clip.length ? '' : '<p class="muted small">在上面选好一拍，点「＋ 加入剪辑」。可以加多段、每段不同速度。</p>';
  app.clip.forEach((c, i) => {
    const el = document.createElement('div');
    el.className = 'cl';
    el.innerHTML = `<b>${i + 1}</b><span>${SN[c.s.stroke]} ${fmt(c.s.t)} vs ${c.m.pro.player.split(' ')[0]}</span>
      <select>${[1, 0.5, 0.25, 0.1].map((r) => `<option value="${r}" ${r === c.speed ? 'selected' : ''}>${r}×</option>`).join('')}</select>
      <button data-op="up">↑</button><button data-op="del">✕</button>`;
    el.querySelector('select').onchange = (e) => { c.speed = +e.target.value; renderClip(); };
    el.querySelector('[data-op=up]').onclick = () => { if (i) { [app.clip[i - 1], app.clip[i]] = [app.clip[i], app.clip[i - 1]]; renderClip(); } };
    el.querySelector('[data-op=del]').onclick = () => { app.clip.splice(i, 1); renderClip(); };
    box.append(el);
  });
}
async function exportClip() {
  if (!app.clip.length || app.busy) return;
  app.busy = true;
  const btn = $('#exportBtn'); btn.disabled = true;
  const out = $('#exportOut'); out.innerHTML = '';
  let rec = null;
  const keep = { swing: app.swing, match: app.match };
  try {
    const portrait = innerHeight > innerWidth;
    PL.P.exportSize = portrait ? { w: 1080, h: 1440 } : { w: 1920, h: 1080 };
    rec = createRecorder($('#stage'), 30);
    const total = app.clip.reduce((t, c) => t + (c.b - c.a) / c.speed, 0);
    let done = 0, on = false;
    for (let i = 0; i < app.clip.length; i++) {
      const c = app.clip[i];
      progress(0.02 + (0.95 * done) / total, `导出中 第 ${i + 1}/${app.clip.length} 段 · 请保持本页在前台`);
      if (on) rec.pause();
      app.swing = c.s;
      await chooseMatchQuiet(c.m);
      if (!(await PL.prepare(c.a, c.b, c.speed))) continue;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (!on) { rec.start(); on = true; } else rec.resume();
      await PL.runOnce();
      done += (c.b - c.a) / c.speed;
    }
    progress(0.98, '正在封装…');
    const blob = await rec.stop(); rec = null;
    const name = `对比剪辑_${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`;
    const file = new File([blob], name, { type: blob.type });
    const u = URL.createObjectURL(blob);
    out.innerHTML = `<video src="${u}" controls playsinline></video>`;
    const canShare = navigator.canShare?.({ files: [file] });
    const save = document.createElement('button');
    save.className = 'primary wide';
    save.textContent = canShare ? '保存到相册 / 分享' : `下载 ${name}（${(blob.size / 1048576).toFixed(1)} MB）`;
    save.onclick = async () => {
      if (canShare) { try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; } }
      const a = document.createElement('a'); a.href = u; a.download = name; document.body.append(a); a.click(); a.remove();
    };
    out.append(save);
    toast('导出完成 ✔');
  } catch (e) { console.error(e); toast('导出失败：' + e.message, 5000); }
  finally {
    if (rec) { try { await rec.stop(); } catch (e) {} }
    PL.P.exportSize = null; PL.P.dirty = true;
    progress(null); btn.disabled = !app.clip.length; app.busy = false;
    app.swing = keep.swing;
    if (keep.match) chooseMatchQuiet(keep.match);
  }
}
/** switch the stage to a pair without touching the list UI */
async function chooseMatchQuiet(m) {
  const s = app.swing, A = app.ses.m.analysis, p = m.pro;
  app.match = m;
  if (!m.warp) { try { m.warp = syncWarp(app.ses.m.track, s, A, p.track, m.swing, p.analysis, m.scale || 1).warp; } catch (e) { m.warp = null; } }
  await PL.setPair({
    user: { url: app.ses.url, track: app.ses.m.track, t: s.t, slow: A.slowmo || 1, hand: A.hand },
    pro: { url: p.url, track: p.track, t: m.swing.t, slow: (p.analysis.slowmo || 1) * (m.scale || 1), hand: p.hand },
    warp: m.warp, stroke: s.stroke, autoplay: false,
    labels: { user: `我 · ${SN[s.stroke]} ${fmt(s.t)}`, pro: `${p.player.split(' ')[0]} · ${SN[s.stroke]}` },
  });
}

/* ---------------- init ---------------- */
function init() {
  PL.init($('#stage'));
  PL.P.onTick = onTick;
  $('#file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; pickFile(f); };
  $('#pickBtn').onclick = () => $('#file').click();
  $('#backBtn').onclick = () => { PL.pause(); if (app.abort) app.abort.abort(); renderHome(); };
  $('#cancelBtn').onclick = () => app.abort?.abort();
  $$('#filters button').forEach((b) => (b.onclick = () => { app.filter = b.dataset.f; renderSwings(); }));
  $('#handSel').onchange = async (e) => {
    if (!app.ses) return;
    app.ses.m.hand = e.target.value;
    app.ses.m.analysis = analyzeTrack(app.ses.m.track, { hand: e.target.value });
    await DB.putMeta(app.ses.m).catch(() => {});
    renderSwings();
    const f = pickBest('forehand') || pickBest('backhand') || pickBest('serve');
    if (f) selectSwing(f);
  };
  $('#playBtn').onclick = () => PL.toggle();
  $('#prevBtn').onclick = () => PL.step(-1);
  $('#nextBtn').onclick = () => PL.step(1);
  $('#stage').onclick = () => PL.toggle();
  $$('#speed button').forEach((b) => (b.onclick = () => { PL.setSpeed(+b.dataset.r); $$('#speed button').forEach((x) => x.classList.toggle('on', x === b)); }));
  const sc = $('#scrub');
  sc.addEventListener('pointerdown', () => { scrubbing = true; PL.pause(); });
  addEventListener('pointerup', () => { scrubbing = false; });
  sc.oninput = () => { const P = PL.P; PL.setRel(-P.before + (+sc.value / 1000) * (P.before + P.after)); };
  $('#addClip').onclick = addClip;
  $('#exportBtn').onclick = exportClip;
  $('#clearClip').onclick = () => { if (app.clip.length && confirm('清空剪辑列表？')) { app.clip = []; renderClip(); $('#exportOut').innerHTML = ''; } };
  addEventListener('keydown', (e) => {
    if (/INPUT|SELECT/.test(document.activeElement.tagName) || $('#work').hidden) return;
    if (e.key === ' ') { e.preventDefault(); PL.toggle(); }
    else if (e.key === 'ArrowLeft') PL.step(-1);
    else if (e.key === 'ArrowRight') PL.step(1);
  });
  renderClip();
  renderHome();
  pros(); // warm up
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
init();
