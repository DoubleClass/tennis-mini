"""Tiny local server for the Mac version (Safari needs HTTP Range requests to play video).
Usage: python3 serve.py [port]   → then open http://localhost:8790
"""
import http.server, os, sys, re, webbrowser

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8790


class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = dict(http.server.SimpleHTTPRequestHandler.extensions_map)
    extensions_map.update({'.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm',
                           '.task': 'application/octet-stream', '.webmanifest': 'application/manifest+json',
                           '.mp4': 'video/mp4', '.json': 'application/json'})

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def send_head(self):
        rng = self.headers.get('Range')
        path = self.translate_path(self.path)
        if not rng or not os.path.isfile(path):
            return super().send_head()
        m = re.match(r'bytes=(\d*)-(\d*)', rng)
        size = os.path.getsize(path)
        start = int(m.group(1)) if m and m.group(1) else 0
        end = int(m.group(2)) if m and m.group(2) else size - 1
        if m and not m.group(1) and m.group(2):
            start, end = size - int(m.group(2)), size - 1
        end = min(end, size - 1)
        f = open(path, 'rb')
        f.seek(start)
        self.send_response(206)
        self.send_header('Content-Type', self.guess_type(path))
        self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, size))
        self.send_header('Content-Length', str(end - start + 1))
        self.end_headers()
        self._left = end - start + 1
        return f

    def copyfile(self, src, dst):
        left = getattr(self, '_left', None)
        if left is None:
            return super().copyfile(src, dst)
        while left > 0:
            b = src.read(min(1 << 16, left))
            if not b:
                break
            dst.write(b)
            left -= len(b)

    def log_message(self, *a):
        pass


if __name__ == '__main__':
    url = 'http://localhost:%d/' % PORT
    print('网球对比已启动：', url, '（关闭这个窗口即退出）')
    if '--no-browser' not in sys.argv:
        webbrowser.open(url)
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
