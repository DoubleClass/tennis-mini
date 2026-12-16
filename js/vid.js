/**
 * vid.js — open a <video> reliably on every browser, iPhone Safari included.
 *
 * iOS Safari does not decode a frame for a video the page created itself (it reads the metadata and then
 * waits for a play/seek), so `loadeddata` may never fire. Here we wait for the metadata, then nudge it with a
 * tiny seek (and play/pause as a last resort), and every wait has a timeout with a readable message.
 */
const ERR_DECODE = '这个视频无法解码（换成 H.264 的 MP4/MOV 试试）';

export function openVideo(v, url, { timeout = 20000 } = {}) {
  v.muted = true; v.playsInline = true; v.preload = 'auto';
  v.setAttribute('playsinline', ''); v.setAttribute('muted', ''); v.setAttribute('webkit-playsinline', '');
  return new Promise((res, rej) => {
    let done = false, nudged = false;
    const finish = (err) => {
      if (done) return;
      done = true; clearTimeout(to); clearTimeout(kick);
      for (const [e, f] of evs) v.removeEventListener(e, f);
      err ? rej(err) : res(v);
    };
    const frame = () => { if (v.readyState >= 2 || nudged) finish(); };
    const meta = () => {
      if (v.readyState >= 2) return finish();
      nudged = true;
      try { v.currentTime = Math.min(0.01, (v.duration || 1) / 2); } catch (e) {}
    };
    const evs = [['loadedmetadata', meta], ['loadeddata', frame], ['canplay', frame], ['seeked', frame], ['error', () => finish(new Error(ERR_DECODE))]];
    for (const [e, f] of evs) v.addEventListener(e, f);
    // last resort for stubborn Safari builds: a muted play/pause forces the first frame
    const kick = setTimeout(() => { if (!done) v.play().then(() => v.pause()).catch(() => {}); }, 2500);
    const to = setTimeout(() => {
      if (v.readyState >= 1) finish(); // metadata is enough; later seeks will load frames
      else finish(new Error('读取视频超时。若视频在 iCloud 里，请先在「照片」里把它下载到手机再选。'));
    }, timeout);
    v.src = url;
    v.load();
  });
}

/** Seek and wait for the frame (with a timeout so one bad frame can't hang anything). */
export function seekTo(v, t, ms = 4000) {
  t = Math.max(0, Math.min(t, Math.max(0, (v.duration || 0) - 0.001)));
  return new Promise((res) => {
    if (Math.abs(v.currentTime - t) < 1e-4 && !v.seeking && v.readyState >= 2) return res(true);
    const done = (ok) => { clearTimeout(to); v.removeEventListener('seeked', on); res(ok); };
    const on = () => done(true);
    const to = setTimeout(() => done(false), ms);
    v.addEventListener('seeked', on);
    v.currentTime = t;
  });
}

/** Hidden-but-attached holder: iOS only decodes frames for videos that are part of the document. */
export function holder() {
  let h = document.getElementById('vids');
  if (!h) { h = document.createElement('div'); h.id = 'vids'; document.body.append(h); }
  return h;
}

export function withTimeout(p, ms, msg) {
  let t;
  return Promise.race([p.finally(() => clearTimeout(t)), new Promise((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); })]);
}
