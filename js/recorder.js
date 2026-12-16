/** Canvas → video file. Prefers MP4 (plays everywhere incl. iPhone Photos), falls back to WebM. */
export function createRecorder(canvas, fps = 30) {
  const stream = canvas.captureStream(fps);
  const types = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const mimeType = types.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
  const rec = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 8e6 } : { videoBitsPerSecond: 8e6 });
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise((res) => (rec.onstop = () => res(new Blob(chunks, { type: rec.mimeType || mimeType || 'video/mp4' }))));
  return {
    get ext() { return /mp4/.test(rec.mimeType || mimeType) ? 'mp4' : 'webm'; },
    start() { rec.start(250); },
    pause() { if (rec.state === 'recording') rec.pause(); },
    resume() { if (rec.state === 'paused') rec.resume(); },
    stop() { if (rec.state !== 'inactive') rec.stop(); stream.getTracks().forEach((t) => t.stop()); return done; },
  };
}
