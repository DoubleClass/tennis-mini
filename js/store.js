/**
 * store.js — on-device persistence (IndexedDB).
 * Keeps the video file itself AND its analysis, so a video picked once on the phone reopens instantly
 * next time without having to choose it again.
 */
const DB = 'tennis-mini', VER = 1;
let dbP = null;
function db() {
  dbP ??= new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('videos')) d.createObjectStore('videos', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbP;
}
function run(store, mode, fn) {
  return db().then((d) => new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req && 'result' in req ? req.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('存储空间不足'));
  }));
}
export const getMeta = (id) => run('meta', 'readonly', (s) => s.get(id)).catch(() => null);
export const putMeta = (m) => run('meta', 'readwrite', (s) => s.put(m));
export const listMeta = () => run('meta', 'readonly', (s) => s.getAll()).catch(() => []);
export const getVideo = (id) => run('videos', 'readonly', (s) => s.get(id)).then((r) => r?.blob || null).catch(() => null);
export const putVideo = (id, blob) => run('videos', 'readwrite', (s) => s.put({ id, blob }));
export async function remove(id) {
  await run('meta', 'readwrite', (s) => s.delete(id)).catch(() => {});
  await run('videos', 'readwrite', (s) => s.delete(id)).catch(() => {});
}
/** Ask the browser not to evict our data (iOS may otherwise clear it after a while). */
export async function persist() { try { return await navigator.storage?.persist?.(); } catch (e) { return false; } }
export async function usage() { try { return await navigator.storage?.estimate?.(); } catch (e) { return null; } }

/** name + size + SHA-256 of first & last 1 MB → stable id for the same file. */
export async function fingerprint(file) {
  const C = 1 << 20;
  const a = new Uint8Array(await file.slice(0, C).arrayBuffer());
  const b = new Uint8Array(await file.slice(Math.max(0, file.size - C)).arrayBuffer());
  const buf = new Uint8Array(a.length + b.length); buf.set(a); buf.set(b, a.length);
  let hex;
  try {
    const h = await crypto.subtle.digest('SHA-256', buf);
    hex = [...new Uint8Array(h)].slice(0, 10).map((x) => x.toString(16).padStart(2, '0')).join('');
  } catch (e) {
    // crypto.subtle needs a secure context (https / localhost); fall back to a simple FNV hash
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < buf.length; i += 7) { h1 = Math.imul(h1 ^ buf[i], 16777619); h2 = Math.imul(h2 ^ buf[buf.length - 1 - i], 2246822519); }
    hex = (h1 >>> 0).toString(16) + (h2 >>> 0).toString(16);
  }
  return `${file.size}-${hex}`;
}
