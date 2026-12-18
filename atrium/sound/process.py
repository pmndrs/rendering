# Turns the picked takes into the files the site serves. Needs numpy and ffmpeg:
#   python process.py
# Reads picks.txt and raw/<sound>/<generation>.mp3, writes files/<sound>-<n>.webm (Opus) and sounds.json.
# Footstep sequences are cut into single steps. One-shots are trimmed and brought to the same peak; loops are left whole,
# because trimming would break the seam, and brought to the same average level. How loud each plays is the site's job.
import json, os, subprocess, sys, tempfile, wave
import numpy as np

RATE = 48000
LOOPS = {'court-air': 2, 'square-day': 1, 'fountain': 1, 'evening-crickets': 2}  # channels
# Music is not a seamless loop: it plays through, rests a while, and starts again.
MUSIC = {'music-afternoon'}
STEPS = {'step-walk', 'step-brisk'}
here = os.path.dirname(os.path.abspath(__file__))
out = os.path.join(here, 'files'); os.makedirs(out, exist_ok=True)
for old in os.listdir(out): os.remove(os.path.join(out, old))
tmp = tempfile.mkdtemp()

def ffmpeg(*args): subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', *args], check=True)

def read(path, channels):
    wav = os.path.join(tmp, 'in.wav'); ffmpeg('-i', path, '-ac', str(channels), '-ar', str(RATE), wav)
    with wave.open(wav) as w: return np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32).reshape(-1, channels) / 32768

def write(name, x, kbps):
    wav = os.path.join(tmp, 'out.wav')
    with wave.open(wav, 'wb') as w:
        w.setnchannels(x.shape[1]); w.setsampwidth(2); w.setframerate(RATE)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes())
    ffmpeg('-i', wav, '-c:a', 'libopus', '-b:a', f'{kbps}k', '-vbr', 'on', os.path.join(out, name))
    return {'file': name, 'seconds': round(len(x) / RATE, 3), 'bytes': os.path.getsize(os.path.join(out, name))}

def level(x, window=0.01):
    n = int(RATE * window); mono = x.mean(1)[: len(x) // n * n].reshape(-1, n)
    return 20 * np.log10(np.sqrt((mono ** 2).mean(1)) + 1e-6)  # dB, one value per 10 ms

def fade(x, start=0.005, end=0.06):
    x = x.copy(); a, b = min(int(RATE * start), len(x) // 2), min(int(RATE * end), len(x) // 2)
    x[:a] *= np.linspace(0, 1, a)[:, None]; x[-b:] *= np.linspace(1, 0, b)[:, None]
    return x

def trim(x, lead=-40, tail=-50, end=0.06):
    db = level(x); loud = np.nonzero(db > db.max() + lead)[0]; audible = np.nonzero(db > db.max() + tail)[0]
    a = max(0, loud[0] * 480 - 480); b = min(len(x), (audible[-1] + 1) * 480 + 2400)
    return fade(x[a:b], end=end)

def steps(x):
    """Each footfall: from just before the level jumps to just before the next one."""
    db = level(x); hot = db > db.max() - 22; starts, last = [], -100
    for i in np.nonzero(hot & ~np.roll(hot, 1))[0]:
        if i - last >= 30: starts.append(i)
        last = i
    cuts = []
    for k, s in enumerate(starts):
        end = min(starts[k + 1] - 3 if k + 1 < len(starts) else len(db), s + 48)
        # A step cut off by the start or the end of the take is no use.
        if s < 2 or (k + 1 == len(starts) and len(db) - s < 30): continue
        cuts.append(fade(x[(s - 2) * 480 : end * 480]))
    return cuts

sounds = {}
for line in open(os.path.join(here, 'picks.txt')).read().split():
    sound, generation = line.split('/')
    entry = sounds.setdefault(sound, {'loop': sound in LOOPS, 'files': []})
    x = read(os.path.join(here, 'raw', sound, generation + '.mp3'), 2 if sound in MUSIC else LOOPS.get(sound, 1))
    n = len(entry['files']) + 1
    if sound in STEPS:
        cuts = steps(x); gain = 10 ** (-3 / 20) / max(abs(c).max() for c in cuts)
        for c in cuts:
            # Feet alternate along the take, so odd and even files are left and right.
            entry['files'].append({**write(f'{sound}-{len(entry["files"]) + 1:02d}.webm', c * gain, 64), 'generation': generation, 'foot': 'left' if len(entry['files']) % 2 == 0 else 'right'})
        print(sound, generation, len(cuts), 'steps', [round(len(c) / RATE, 2) for c in cuts])
    elif sound in MUSIC:
        x = trim(x, lead=-45, tail=-45, end=3); x = x * 10 ** (-24 / 20) / np.sqrt((x ** 2).mean())
        entry['files'].append({**write(f'{sound}-{n}.webm', x, 128), 'generation': generation})
        print(sound, generation, round(len(x) / RATE, 2), 's, peak', round(20 * np.log10(abs(x).max()), 1), 'dB')
    elif sound in LOOPS:
        x = x * 10 ** (-26 / 20) / np.sqrt((x ** 2).mean())
        entry['files'].append({**write(f'{sound}-{n}.webm', x, 96 if x.shape[1] == 2 else 64), 'generation': generation})
        print(sound, generation, round(len(x) / RATE, 2), 's loop, peak', round(20 * np.log10(abs(x).max()), 1), 'dB')
    else:
        x = trim(x); x = x * 10 ** (-3 / 20) / abs(x).max()
        entry['files'].append({**write(f'{sound}-{n}.webm', x, 64), 'generation': generation})
        print(sound, generation, round(len(x) / RATE, 2), 's')
json.dump(sounds, open(os.path.join(here, 'sounds.json'), 'w'), indent=1)
print('total', round(sum(f['bytes'] for s in sounds.values() for f in s['files']) / 1e6, 2), 'MB in', sum(len(s['files']) for s in sounds.values()), 'files')
