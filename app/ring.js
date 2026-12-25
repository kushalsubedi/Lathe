// The ring: the whole song's waveform wrapped around its cover. Drag it to seek.
// The song is analysed from a small second copy rather than by tapping the player, because
// phones stop playback in the background when the audio is routed through Web Audio.
import { streamURL } from './ui.js';

const BARS = 200, BANDS = 20, FPS = 20, cache = new Map();

export async function analyse(song, signal) {
  if (cache.has(song.id)) return cache.get(song.id);
  if (song.duration > 900 || navigator.connection?.saveData) return null;
  const r = await fetch(streamURL(song, true), { signal });
  if (!r.ok) return null;
  const buf = await r.arrayBuffer(); let audio;
  for (const rate of [8000, 22050, 44100]) {
    try { audio = await new OfflineAudioContext(1, 1, rate).decodeAudioData(buf.slice(0)); break; } catch { /* try the next rate */ }
  }
  if (!audio || signal.aborted) return null;
  const out = measure(audio.getChannelData(0), audio.sampleRate);
  cache.set(song.id, out); if (cache.size > 12) cache.delete(cache.keys().next().value);
  return out;
}

function measure(x, rate) {
  const peaks = new Float32Array(BARS), per = x.length / BARS;
  for (let b = 0; b < BARS; b++) {
    let sum = 0, n = 0; for (let i = Math.floor(b * per); i < (b + 1) * per; i += 3) { sum += x[i] * x[i]; n++; }
    peaks[b] = Math.sqrt(sum / (n || 1));
  }
  const top = Math.max(...peaks) || 1; for (let b = 0; b < BARS; b++) peaks[b] = Math.max(.06, (peaks[b] / top) ** .8);
  const N = 256, hop = rate / FPS, stride = Math.max(1, Math.round(rate / 8000)), frames = Math.floor((x.length - N * stride) / hop);
  const bands = new Uint8Array(Math.max(0, frames) * BANDS), re = new Float32Array(N), im = new Float32Array(N), hi = new Float32Array(BANDS).fill(1e-6), raw = new Float32Array(bands.length);
  const edge = Array.from({ length: BANDS + 1 }, (_, i) => Math.max(i + 1, Math.round(2 * (100 / 2) ** (i / BANDS))));
  for (let f = 0; f < frames; f++) {
    const s = Math.floor(f * hop);
    for (let i = 0; i < N; i++) { re[i] = x[s + i * stride] * (.5 - .5 * Math.cos(2 * Math.PI * i / N)); im[i] = 0; }
    fft(re, im);
    for (let b = 0; b < BANDS; b++) {
      let m = 0; for (let k = edge[b]; k < edge[b + 1]; k++) m = Math.max(m, Math.hypot(re[k], im[k]));
      raw[f * BANDS + b] = m; if (m > hi[b]) hi[b] = m;
    }
  }
  for (let i = 0; i < raw.length; i++) bands[i] = 255 * Math.sqrt(raw[i] / hi[i % BANDS]);
  return { peaks, bands, frames };
}
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) [re[i], re[j]] = [re[j], re[i]]; }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len;
    for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) {
      const c = Math.cos(a * k), s = Math.sin(a * k), p = i + k, q = p + len / 2;
      const tr = re[q] * c - im[q] * s, ti = re[q] * s + im[q] * c;
      re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
    }
  }
}

export class Ring {
  constructor(canvas, { position, playing, seek, preview }) {
    Object.assign(this, { canvas, position, playing, seek, preview, data: null, live: new Float32Array(BANDS), grow: 0, drag: null });
    this.calm = matchMedia('(prefers-reduced-motion: reduce)');
    new ResizeObserver(() => { const d = Math.min(devicePixelRatio || 1, 2); canvas.width = canvas.height = Math.round(canvas.clientWidth * d); this.wake(); }).observe(canvas);
    canvas.addEventListener('pointerdown', e => { const p = this.at(e); if (!p.on) return; canvas.setPointerCapture(e.pointerId); this.drag = p.f; this.preview(p.f); this.wake(); });
    canvas.addEventListener('pointermove', e => {
      const p = this.at(e); canvas.style.cursor = p.on || this.drag != null ? 'pointer' : '';
      if (this.drag == null) return;
      // Dragging past the top must not jump between the end and the start.
      this.drag = Math.abs(p.f - this.drag) > .5 ? (this.drag > .5 ? .999 : 0) : p.f; this.preview(this.drag); this.wake();
    });
    const end = ok => { if (this.drag == null) return; const f = this.drag; this.drag = null; this.preview(null); if (ok) this.seek(f); this.wake(); };
    canvas.addEventListener('pointerup', () => end(true)); canvas.addEventListener('pointercancel', () => end(false));
    document.addEventListener('visibilitychange', () => this.wake());
  }
  at(e) {
    const r = this.canvas.getBoundingClientRect(), x = e.clientX - r.left - r.width / 2, y = e.clientY - r.top - r.height / 2, d = Math.hypot(x, y) / (r.width / 2);
    return { on: d > .6 && d < 1.06, f: ((Math.atan2(x, -y) / (2 * Math.PI)) + 1) % 1 };
  }
  set(data) { this.data = data; this.grow = this.calm.matches ? 1 : 0; this.wake(); }
  wake() { if (!this.raf) this.raf = requestAnimationFrame(t => this.frame(t)); }
  frame() {
    this.raf = 0; if (document.hidden || !this.canvas.width) return;
    const { t, d } = this.position(), on = this.playing() && !this.calm.matches, D = this.data;
    let moving = on; if (D && this.grow < 1) { this.grow = Math.min(1, this.grow + .045); moving = true; }
    const f = D && Math.min(D.frames - 1, Math.floor(t * FPS));
    for (let b = 0; b < BANDS; b++) {
      const want = on && D && f >= 0 ? D.bands[f * BANDS + b] / 255 : 0;
      this.live[b] += (want - this.live[b]) * (want > this.live[b] ? .5 : .14); if (this.live[b] > .01) moving = true;
    }
    this.draw(this.drag ?? (d ? t / d : 0));
    if (moving) this.wake(); else if (this.playing()) setTimeout(() => this.wake(), 250);
  }
  draw(at) {
    const c = this.canvas, g = c.getContext('2d'), R = c.width / 2, css = getComputedStyle(c), inner = R * .72, room = R * .25;
    const ease = 1 - (1 - this.grow) ** 3; g.clearRect(0, 0, c.width, c.width); g.lineCap = 'round'; g.lineWidth = R * .0165;
    const done = css.getPropertyValue('--accent'), rest = css.getPropertyValue('--groove');
    for (let i = 0; i < BARS; i++) {
      const a = (i + .5) / BARS * 2 * Math.PI, mid = Math.abs(i - BARS / 2) / (BARS / 2), peak = this.data ? this.data.peaks[i] * ease : 0;
      const len = room * Math.min(1, .03 + peak * (.55 + .45 * this.live[Math.min(BANDS - 1, Math.floor(mid * BANDS))]));
      const s = Math.sin(a), k = -Math.cos(a); g.strokeStyle = (i + .5) / BARS <= at ? done : rest;
      g.beginPath(); g.moveTo(R + s * inner, R + k * inner); g.lineTo(R + s * (inner + len), R + k * (inner + len)); g.stroke();
    }
    const a = at * 2 * Math.PI, s = Math.sin(a), k = -Math.cos(a);
    g.strokeStyle = css.getPropertyValue('--ink'); g.lineWidth = R * .02;
    g.beginPath(); g.moveTo(R + s * inner * .985, R + k * inner * .985); g.lineTo(R + s * R * .98, R + k * R * .98); g.stroke();
  }
}
