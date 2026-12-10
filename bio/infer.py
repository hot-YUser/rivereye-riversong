"""infer.py: the models of rivereye-bio.

    python infer.py serve                     resident audio worker (server.py keeps one running): BirdNET and Perch stay
                                              loaded; each job is a 4-byte big-endian length + WAV bytes on stdin, each answer
                                              a 4-byte length + JSON on stdout. Exits on EOF (server.py ends it after 10 idle minutes).
    python infer.py audio  < recording.wav    one job in its own process -> JSON on stdout
    python infer.py image  < photo.jpg        one job in its own process (BioCLIP is too large to stay next to the audio models)

Audio: 16-bit PCM WAV (mono or stereo, 8-96 kHz, up to 60 s), resampled with soxr to each model's rate.
  BirdNET v2.4: 3 s windows at 48 kHz, sigmoid scores, 6,522 classes (birds plus human/dog/engine/noise classes).
                dfttrunc file: bit-identical to the original, faster on CPU.
  Perch v2:     5 s windows at 32 kHz, 14,795 classes (birds, frogs, insects, mammals plus FSD50K sound events).
  Measured on a 2-core ARM Linux host: both resident 336 MiB (peak 462 MiB); a 5 s chunk 0.25 s, a 60 s clip about 3 s.
Species are kept only when they are on the Taiwan list (iNaturalist Taiwan research-grade species, tw_species.tsv),
under the list's scientific name and zh-TW name (a model label that is an alias on the list counts as that species).
Each species carries the windows it was heard in (times, seconds from the start). The tiering (likely / maybe) is done
by the caller, which also knows recent nearby records.
Non-species classes are reported too, as the model names them (birdnet_events / perch_events: human voice, engine, dog,
rain, ...): BirdNET's own sigmoid, Perch's FSD50K logits through sigmoid(logit - 5), top 8 at 0.1 or more.
Image (BioCLIP 2, optional): visual encoder ONNX + precomputed text embeddings of the Taiwan species list.
Models live in MODELS (default /models); see models.json for files and SHA-256.
"""
import gc
import io
import json
import os
import struct
import sys
import wave

import numpy as np

MODELS = os.environ.get('MODELS', '/models')
MAX_SECONDS = 61
BIRDNET = 'BirdNET_v2.4_int8_arm_dfttrunc.onnx'
PERCH = 'perch_v2_int8_arm.onnx'
HEARD = 0.3  # a window counts as "heard there" for the timeline at this score

# sound-event classes we report as the soundscape (Perch / FSD50K names) and as human presence (both models)
SOUNDS = {'Stream': 'stream', 'Gurgling': 'stream', 'Waterfall': 'stream', 'Rain': 'rain', 'Raindrop': 'rain', 'Wind': 'wind',
          'Thunder': 'thunder', 'Engine': 'engine', 'Vehicle': 'engine', 'Car': 'engine', 'Motorcycle': 'engine', 'Dog': 'dog'}
HUMAN_PERCH = {'Human_voice', 'Speech', 'Conversation', 'Male_speech_and_man_speaking', 'Female_speech_and_woman_speaking',
               'Child_speech_and_kid_speaking', 'Laughter', 'Shout', 'Singing', 'Male_singing', 'Female_singing', 'Whispering', 'Chatter', 'Crowd'}
HUMAN_BIRDNET = {'Human vocal', 'Human whistle'}
# BirdNET's classes that are not species (its label list mixes them in with the birds)
EVENTS_BIRDNET = {'Human vocal', 'Human non-vocal', 'Human whistle', 'Dog', 'Engine', 'Environmental', 'Fireworks', 'Gun',
                  'Noise', 'Power tools', 'Siren'}

_cache = {}  # resident mode: sessions, labels and the Taiwan list stay here between jobs


def cached(key, make, keep):
    if key in _cache:
        return _cache[key]
    v = make()
    if keep:
        _cache[key] = v
    return v


def taiwan():
    """sci name -> (zh name, iconic class, sci name on the list) for species on the Taiwan list; the model labels that
    name a listed species differently (the aliases column, see twlist.py) point to the same entry."""
    out, alias = {}, {}
    with open(os.path.join(MODELS, 'tw_species.tsv'), encoding='utf-8') as f:
        for line in f:
            p = line.rstrip('\n').split('\t')
            if len(p) >= 4:
                out[p[1]] = (p[2].split(' ')[0].split('(')[0], p[3], p[1])
                for a in p[7].split(',') if len(p) > 7 and p[7] else []:
                    alias[a] = out[p[1]]
    for a, v in alias.items():
        out.setdefault(a, v)
    return out


def read_wav(data):
    with wave.open(io.BytesIO(data)) as w:
        ch, width, rate, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
        if width != 2 or ch not in (1, 2) or not 8000 <= rate <= 96000:
            raise ValueError('need 16-bit PCM WAV')
        n = min(n, rate * MAX_SECONDS)
        pcm = np.frombuffer(w.readframes(n), dtype='<i2').astype(np.float32) / 32768.0
    if ch == 2:
        pcm = pcm.reshape(-1, 2).mean(axis=1)
    return pcm, rate


def windows(x, size):
    """non-overlapping windows; the last partial one is zero-padded (dropped when shorter than a third of a window)."""
    out, starts = [], []
    for s in range(0, max(1, len(x)), size):
        seg = x[s:s + size]
        if len(seg) < size:
            if s > 0 and len(seg) < size // 3:
                break
            seg = np.pad(seg, (0, size - len(seg)))
        out.append(seg)
        starts.append(s)
    return np.stack(out).astype(np.float32), starts


def session(path):
    import onnxruntime as ort
    opt = ort.SessionOptions()
    opt.intra_op_num_threads = int(os.environ.get('THREADS', '2'))
    opt.enable_cpu_mem_arena = False
    return ort.InferenceSession(path, opt, providers=['CPUExecutionProvider'])


def sigmoid(x):
    return 1.0 / (1.0 + np.exp(-np.clip(x, -40, 40)))


def labels_of(name):
    with open(os.path.join(MODELS, 'birdnet_labels.txt' if name == 'birdnet' else 'perch_v2_labels.txt'), encoding='utf-8') as f:
        labels = f.read().splitlines()
    return labels if name == 'birdnet' else labels[1:]  # Perch: the first line is the label-set name


def run_model(name, pcm, rate, tw, keep):
    """Scores per class: max over the windows, plus the windows each species was heard in.
    BirdNET: sigmoid of its logits (calibrated by design). Perch: its logits are not calibrated (top classes sit at 8-11),
    so species scores are a softmax over the Taiwan species only, per window; human and soundscape use the raw logits."""
    import soxr
    if name == 'birdnet':
        sr, size, model, out, inp = 48000, 144000, BIRDNET, 'output', 'input'
    else:
        sr, size, model, out, inp = 32000, 160000, PERCH, 'label', 'inputs'
    labels = cached(name + ':labels', lambda: labels_of(name), keep)
    x = soxr.resample(pcm, rate, sr) if rate != sr else pcm
    batch, starts = windows(x, size)
    s = cached(name, lambda: session(os.path.join(MODELS, model)), keep)
    logits = np.concatenate([s.run([out], {inp: batch[i:i + 4]})[0] for i in range(0, len(batch), 4)])  # small batches: low peak memory
    if not keep:
        del s
        gc.collect()
    sci = cached(name + ':sci', lambda: [lab.split('_')[0] for lab in labels] if name == 'birdnet' else labels, keep)
    keepcol = cached(name + ':tw', lambda: np.array([n in tw for n in sci]), keep)
    sounds, share = {}, {}
    if name == 'birdnet':
        scores = sigmoid(logits)
        human = float(max(scores[:, i].max() for i, n in enumerate(sci) if n in HUMAN_BIRDNET))
    else:
        z = logits[:, keepcol]
        z = np.exp(z - z.max(axis=1, keepdims=True))
        z /= z.sum(axis=1, keepdims=True)
        scores = np.zeros_like(logits)
        scores[:, keepcol] = z
        human = float(max(logits[:, i].max() for i, n in enumerate(labels) if n in HUMAN_PERCH))
        for i, n in enumerate(labels):
            if n in SOUNDS:
                v = sigmoid(logits[:, i] - 5.0)  # the logit scale is not calibrated: 5 is about "clearly there"
                k = SOUNDS[n]
                sounds[k] = max(sounds.get(k, 0), round(float(v.max()), 3))
                share[k] = max(share.get(k, 0), round(float((v >= 0.5).mean()), 3))  # part of the clip it is there
    # classes that are not species, as the model names them (Perch: the FSD50K labels are the ones without a space)
    evcol = cached(name + ':ev', lambda: np.array([(n in EVENTS_BIRDNET) if name == 'birdnet' else (' ' not in n) for n in sci]), keep)
    ev = scores if name == 'birdnet' else sigmoid(logits - 5.0)
    eb = np.where(evcol, ev.max(axis=0), 0)
    eat = ev.argmax(axis=0)
    events = []
    for i in np.argsort(-eb)[:8]:
        if eb[i] < 0.1:
            break
        times = [round(starts[w] / sr, 1) for w in np.nonzero(ev[:, i] >= HEARD)[0]] or [round(starts[eat[i]] / sr, 1)]
        events.append({'label': sci[i], 'score': round(float(eb[i]), 3), 't0': round(starts[eat[i]] / sr, 1), 'times': times})
    best = np.where(keepcol, scores.max(axis=0), 0)
    at = scores.argmax(axis=0)
    species = []
    for i in np.argsort(-best)[:12]:
        if best[i] < 0.05:
            break
        zh, group, name = tw[sci[i]]
        times = [round(starts[w] / sr, 1) for w in np.nonzero(scores[:, i] >= HEARD)[0]] or [round(starts[at[i]] / sr, 1)]
        species.append({'sci': name, 'zh': zh, 'group': group, 'score': round(float(best[i]), 3),
                        't0': round(starts[at[i]] / sr, 1), 'times': times})
    return species, sounds, share, round(human, 3), events


def audio(data, keep=False):
    pcm, rate = read_wav(data)
    tw = cached('tw', taiwan, keep)
    out = {'seconds': round(len(pcm) / rate, 1)}
    for name in ('birdnet', 'perch'):
        try:
            sp, sounds, share, human, events = run_model(name, pcm, rate, tw, keep)
            out[name] = sp
            out[name + '_events'] = events
            out['human_' + name] = human  # BirdNET: sigmoid score; Perch: raw logit of the speech classes
            if sounds:
                out['sounds'] = {k: v for k, v in sounds.items() if v >= 0.05}
                out['share'] = {k: v for k, v in share.items() if v > 0}
        except FileNotFoundError:
            out[name] = None  # this model is not installed
        if not keep:
            gc.collect()
    return out


def image(data):
    """BioCLIP 2: cosine similarity between the photo embedding and the Taiwan species text embeddings."""
    from PIL import Image
    path = os.path.join(MODELS, 'bioclip2_visual_int8.onnx')
    if not os.path.exists(path):
        return {'bioclip': None}
    img = Image.open(io.BytesIO(data)).convert('RGB')
    w, h = img.size
    s = 224 / min(w, h)
    img = img.resize((max(224, round(w * s)), max(224, round(h * s))), Image.BICUBIC)
    w, h = img.size
    img = img.crop(((w - 224) // 2, (h - 224) // 2, (w - 224) // 2 + 224, (h - 224) // 2 + 224))
    x = np.asarray(img, dtype=np.float32) / 255.0
    x = (x - np.array([0.48145466, 0.4578275, 0.40821073], dtype=np.float32)) / np.array([0.26862954, 0.26130258, 0.27577711], dtype=np.float32)
    x = x.transpose(2, 0, 1)[None]
    sess = session(path)
    v = sess.run(None, {sess.get_inputs()[0].name: x})[0][0]
    del sess
    gc.collect()
    v = v / np.linalg.norm(v)
    emb = np.load(os.path.join(MODELS, 'bioclip2_tw_text.npy'), mmap_mode='r')  # [species, dim] float16, normalised; read in slices
    with open(os.path.join(MODELS, 'bioclip2_tw_names.tsv'), encoding='utf-8') as f:
        names = [line.rstrip('\n').split('\t') for line in f]
    logits = np.concatenate([np.asarray(emb[i:i + 4096], dtype=np.float32) @ v for i in range(0, emb.shape[0], 4096)]) * 100.0
    p = np.exp(logits - logits.max())
    p /= p.sum()
    entropy = float(-np.sum(p * np.log2(np.maximum(p, 1e-12))))
    top = np.argsort(-p)[:5]
    return {
        'bioclip': [{'sci': names[i][0], 'zh': names[i][1], 'group': names[i][2], 'score': round(float(p[i]), 3)} for i in top],
        'entropy': round(entropy, 3),
    }


def serve():
    """Resident worker: load both audio models now (that is what warming means), then answer jobs until stdin closes."""
    inp, outp = sys.stdin.buffer, sys.stdout.buffer
    try:
        audio(silence(), keep=True)
    except Exception as e:  # models missing or broken: report on every job instead of dying
        sys.stderr.write('warm failed: %s\n' % e)
    outp.write(struct.pack('>I', 2) + b'{}')  # ready
    outp.flush()
    while True:
        head = inp.read(4)
        if len(head) < 4:
            return
        n = struct.unpack('>I', head)[0]
        data = inp.read(n)
        try:
            res = audio(data, keep=True)
        except ValueError as e:
            res = {'error': str(e)}
        b = json.dumps(res, ensure_ascii=False).encode('utf-8')
        outp.write(struct.pack('>I', len(b)) + b)
        outp.flush()


def silence():
    """one second of silence as a WAV: runs every model once so the first real job is fast."""
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(32000)
        w.writeframes(b'\0\0' * 32000)
    return buf.getvalue()


if __name__ == '__main__':
    if sys.argv[1] == 'serve':
        serve()
        sys.exit(0)
    data = sys.stdin.buffer.read()
    try:
        res = audio(data) if sys.argv[1] == 'audio' else image(data)
    except ValueError as e:
        res = {'error': str(e)}
    sys.stdout.buffer.write(json.dumps(res, ensure_ascii=False).encode('utf-8'))
