"""server.py: RiverEye species recognition service (container rivereye-bio, network agents, no host port).

    GET  /healthz     which models are installed, whether the audio models are resident
    POST /v1/warm     load the audio models now (RiverEye calls it when someone opens the listening screen); answers at once
    POST /v1/audio    16-bit PCM WAV (<= 8 MiB, <= 60 s) -> BirdNET + Perch results (infer.py)
    POST /v1/image    JPEG/PNG (<= 6 MiB)                -> BioCLIP 2 top 5, or {"bioclip": null} when it is not installed

The POSTs need Authorization: Bearer $BIO_TOKEN. Audio goes to one resident worker (infer.py serve: both audio models
stay loaded, a 5 s chunk takes about 0.25 s); it ends after 10 idle minutes and gives its memory back. Images run in
their own process (BioCLIP peaks near the memory limit), so the resident worker is stopped first. Jobs run one at a
time. A job killed by the memory limit answers 503; after that the image model is switched off for an hour.
Standard library only (the models need onnxruntime, numpy, soxr and pillow, inside infer.py).
"""
import hmac
import json
import os
import signal
import struct
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODELS = os.environ.get('MODELS', '/models')
TOKEN = os.environ.get('BIO_TOKEN', '')
PORT = int(os.environ.get('PORT', '8490'))
IDLE = int(os.environ.get('IDLE_SECONDS', '600'))
INFER = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'infer.py')
LIMITS = {'/v1/audio': 8 << 20, '/v1/image': 6 << 20, '/v1/warm': 1}
job = threading.Lock()
image_off_until = 0.0


def installed():
    has = lambda f: os.path.exists(os.path.join(MODELS, f))
    return {'birdnet': has('BirdNET_v2.4_int8_arm_dfttrunc.onnx'), 'perch': has('perch_v2_int8_arm.onnx'),
            'bioclip': has('bioclip2_visual_int8.onnx') and time.time() >= image_off_until}


class Worker:
    """The resident audio worker. Every method is called with `job` held, except idle(), which takes it."""

    def __init__(self):
        self.p = None
        self.used = 0.0

    def alive(self):
        return self.p is not None and self.p.poll() is None

    def start(self):
        if self.alive():
            return
        self.p = subprocess.Popen([sys.executable, '-I', INFER, 'serve'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, env=dict(os.environ, MODELS=MODELS))
        self.read()  # the ready message: both models are loaded
        self.used = time.time()

    def read(self):
        head = self.p.stdout.read(4)
        if len(head) < 4:
            raise OSError('worker ended')
        return self.p.stdout.read(struct.unpack('>I', head)[0])

    def ask(self, data):
        self.start()
        self.p.stdin.write(struct.pack('>I', len(data)) + data)
        self.p.stdin.flush()
        out = self.read()
        self.used = time.time()
        return json.loads(out)

    def stop(self):
        if self.p is None:
            return
        try:
            self.p.stdin.close()
            self.p.wait(timeout=5)
        except Exception:
            self.p.kill()
        self.p = None

    def idle(self):
        while True:
            time.sleep(30)
            with job:
                if self.alive() and time.time() - self.used > IDLE:
                    self.stop()
                    print('audio models unloaded (idle)', flush=True)


worker = Worker()


class Handler(BaseHTTPRequestHandler):
    def send(self, status, body):
        b = json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def log_message(self, fmt, *args):  # one line per job is printed below; no request log with addresses
        pass

    def do_GET(self):
        if self.path == '/healthz':
            return self.send(200, {'ok': True, 'models': installed(), 'warm': worker.alive()})
        self.send(404, {'error': 'not found'})

    def do_POST(self):
        global image_off_until
        limit = LIMITS.get(self.path)
        if not limit:
            return self.send(404, {'error': 'not found'})
        got = self.headers.get('Authorization', '')
        if not TOKEN or not hmac.compare_digest(got.encode(), ('Bearer ' + TOKEN).encode()):
            return self.send(401, {'error': 'unauthorized'})
        n = int(self.headers.get('Content-Length') or 0)
        if self.path == '/v1/warm':
            if n:
                self.rfile.read(min(n, 1024))
            threading.Thread(target=warm, daemon=True).start()
            return self.send(202, {'warm': worker.alive()})
        if n <= 0 or n > limit:
            return self.send(413, {'error': 'too large'})
        data = self.rfile.read(n)
        if self.path == '/v1/audio':
            return self.audio(data)
        if not installed()['bioclip']:
            return self.send(200, {'bioclip': None})
        if not job.acquire(timeout=90):
            return self.send(503, {'error': 'busy'})
        t0 = time.time()
        try:
            worker.stop()  # BioCLIP and the resident audio models do not fit in memory together
            r = subprocess.run([sys.executable, '-I', INFER, 'image'], input=data, capture_output=True, timeout=150, env=dict(os.environ, MODELS=MODELS))
        except subprocess.TimeoutExpired:
            print('image timeout', flush=True)
            return self.send(503, {'error': 'timeout'})
        finally:
            job.release()
        ms = int((time.time() - t0) * 1000)
        if r.returncode != 0:
            killed = r.returncode < 0 or r.returncode == 137
            if killed:
                image_off_until = time.time() + 3600
            print('image failed rc=%d %dms %s' % (r.returncode, ms, r.stderr.decode('utf-8', 'replace')[-300:].replace('\n', ' ')), flush=True)
            return self.send(503, {'error': 'killed' if killed else 'failed'})
        try:
            out = json.loads(r.stdout)
        except ValueError:
            return self.send(503, {'error': 'bad output'})
        if out.get('error'):
            return self.send(400, out)
        print('image ok %dms' % ms, flush=True)
        self.send(200, out)

    def audio(self, data):
        if not job.acquire(timeout=60):
            return self.send(503, {'error': 'busy'})
        t0 = time.time()
        try:
            out = worker.ask(data)
        except Exception as e:  # killed by the memory limit, or broken: the next job starts a new worker
            worker.stop()
            print('audio failed %s' % e, flush=True)
            return self.send(503, {'error': 'failed'})
        finally:
            job.release()
        if out.get('error'):
            return self.send(400, out)
        print('audio ok %.1fs %dms' % (out.get('seconds', 0), int((time.time() - t0) * 1000)), flush=True)
        self.send(200, out)


def warm():
    if not job.acquire(timeout=60):
        return
    try:
        t0 = time.time()
        if not worker.alive():
            worker.start()
            print('audio models loaded %dms' % int((time.time() - t0) * 1000), flush=True)
        worker.used = time.time()
    except Exception as e:
        worker.stop()
        print('warm failed %s' % e, flush=True)
    finally:
        job.release()


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, lambda *_: os._exit(0))  # PID 1 in the container: stop at once (the worker dies with its stdin)
    print('rivereye-bio on :%d, models %s' % (PORT, installed()), flush=True)
    threading.Thread(target=worker.idle, daemon=True).start()
    ThreadingHTTPServer(('0.0.0.0', PORT), Handler).serve_forever()
