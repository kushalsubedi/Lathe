// Small shared pieces: DOM building, server calls, title clean-up, covers and colour.
export const $ = s => document.querySelector(s);

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || (v === false && !k.startsWith('aria-'))) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true && !k.startsWith('aria-') ? '' : v);
  }
  el.append(...kids.flat(9).filter(k => k != null && k !== false));
  return el;
}

const PATHS = {
  play: 'M7 4.5v15l12.5-7.5z', pause: 'M7 5h3.6v14H7zM13.4 5H17v14h-3.6z',
  next: 'M5 5v14l9.5-7zM16 5h3v14h-3z', prev: 'M19 5v14l-9.5-7zM5 5h3v14H5z',
  heart: 'M12 20.5C5 15.4 2.8 12 2.8 8.7A4.7 4.7 0 0 1 12 7a4.7 4.7 0 0 1 9.2 1.7c0 3.3-2.2 6.7-9.2 11.8z',
};
const LINES = {
  shuffle: 'M3 7h3.500c5 0 6 10 11 10H21M18 14l3 3-3 3M3 17h3.500c1.7 0 2.9-1.2 3.9-2.800M13.3 9.800C14.4 8.2 15.6 7 17.5 7H21M18 4l3 3-3 3',
  repeat: 'M4 12V9.500A3.5 3.5 0 0 1 7.5 6H20M17 3l3 3-3 3M20 12v2.500a3.5 3.5 0 0 1-3.5 3.500H4M7 21l-3-3 3-3',
  heartline: PATHS.heart, down: 'M5 9l7 7 7-7', close: 'M6 6l12 12M18 6L6 18', back: 'M15 5l-7 7 7 7',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.500L20 20',
  list: 'M4 7h11M4 12h11M4 17h7M19 11v8M19 11l-3 2', add: 'M12 5v14M5 12h14', download: 'M12 4v11M7 10.5l5 5 5-5M5 20h14',
};
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), p = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  p.setAttribute('d', PATHS[name] || LINES[name]);
  svg.classList.add(PATHS[name] ? 'solid' : 'stroke'); svg.append(p);
  return svg;
}
export const iconButton = (name, label, onclick, cls = '') => h('button', { type: 'button', class: 'ib ' + cls, 'aria-label': label, title: label, onclick }, icon(name));

let toastTimer;
export function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 4000);
}

export class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
async function request(url, opts) {
  let r;
  try { r = await fetch(url, opts); } catch { throw new ApiError("Can't reach your server. Check that Tailscale is on.", 0); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401) dispatchEvent(new Event('signedout'));
    throw new ApiError(data.error || `The server answered with an error (${r.status}).`, r.status);
  }
  return data;
}
export const get = url => request(url);
export const post = (url, body, extra) => request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...extra });
export async function nd(method, params = {}) {
  const r = (await get(`/api/nd/${method}?${new URLSearchParams(params)}`))['subsonic-response'];
  if (r.status !== 'ok') throw new ApiError(r.error?.message || 'Navidrome could not do that.', 500);
  return r;
}

// Downloaded files often carry the website name and bitrate in place of real tags.
export function tidy(s) {
  let title = s.title || 'Untitled', artist = s.displayArtist || s.artist || '';
  if (/^\[?unknown artist\]?$/i.test(artist)) artist = '';
  const before = title;
  title = title.replace(/^\s*[\w-]+\.(com|net|org|me|io|app)\s*[-_–]\s*/i, '').replace(/[-_. ]*(ytshorts)?\.?savetube\.me$/i, '')
    .replace(/\s*[([]\s*\d+\s*kbps\s*[)\]]/ig, '');
  if (!artist || title !== before) title = title.replace(/\s*\(\d{1,2}\)$/, '');
  if (!artist) {
    const m = title.match(/^(.{2,80}?)\s+-\s+(.{1,200})$/);
    if (m) { artist = m[1]; title = m[2]; }
  }
  const album = /^\[?unknown album\]?$/i.test(s.album || '') ? '' : s.album || '';
  return { id: s.id, title: title.trim() || before, artist, album, albumId: s.albumId, artistId: s.artistId,
    cover: s.coverArt || '', duration: s.duration || 0, size: s.size || 0, genres: (s.genres || []).map(g => g.name).concat(s.genre || []), starred: !!s.starred, created: s.created || '', track: s.track || 0 };
}

// The same song saved twice (Song.mp3, Song (1).mp3, a copied folder) shows once. Copies are the same title and
// artist within 2 seconds; the one kept is the hearted, then the biggest file, so plays and hearts stay on one copy.
export function unique(songs) {
  const best = (a, b) => (b.starred - a.starred) || (b.size - a.size) || a.created.localeCompare(b.created) || a.id.localeCompare(b.id);
  const fold = x => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim(), groups = new Map(), keep = new Set();
  for (const x of songs) { const k = `${fold(x.title)}|${fold(x.artist)}`; groups.set(k, [...(groups.get(k) || []), x]); }
  for (const g of groups.values()) {
    const left = [...g].sort(best);
    while (left.length) { const top = left.shift(); keep.add(top); for (let i = left.length - 1; i >= 0; i--) if (Math.abs(left[i].duration - top.duration) <= 2) left.splice(i, 1); }
  }
  return songs.filter(x => keep.has(x));
}

export const time = s => { s = Math.max(0, Math.floor(s || 0)); const m = Math.floor(s / 60), x = String(s % 60).padStart(2, '0');
  return m < 60 ? `${m}:${x}` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${x}`; };
export const size = b => b < 1e9 ? `${Math.max(1, Math.round(b / 1e6))} MB` : `${(b / 1e9).toFixed(1)} GB`;
export const plural = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function hash(str) { let x = 2166136261; for (const c of str) x = Math.imul(x ^ c.codePointAt(0), 16777619); return x >>> 0; }
const seedOf = s => hash(`${s.title || s.name}|${s.artist || ''}`.toLowerCase());

// Songs without a cover get a sleeve drawn from their name: always the same one for the same song.
export function sleeve(s) {
  let x = seedOf(s); const rnd = n => { x = Math.imul(x ^ (x >>> 15), 2246822519) >>> 0; return x % n; };
  const { hue, hue2 } = sleeveHues(s);
  const col = [`oklch(.45 .13 ${hue})`, `oklch(.8 .14 ${hue2})`, `oklch(.62 .15 ${hue})`, `oklch(.94 .04 ${hue2})`];
  const cx = [0, 100, 200][rnd(3)], cy = [0, 100, 200][rnd(3)], step = 14 + rnd(16); let art = '';
  const kind = rnd(3), turn = rnd(4);
  for (let i = 9; i > 0; i--) {
    const f = col[kind === 1 ? 1 + (i + rnd(2)) % 3 : [1, 0, 2, 3][(i + turn) % 4]];
    if (kind === 0) art += `<circle cx="${cx}" cy="${cy}" r="${i * step}" fill="${f}"/>`;
    else if (kind === 1) art += `<rect x="${(i - 1) * 24 - 8}" y="${100 - 20 - rnd(80)}" width="${8 + rnd(14)}" height="${60 + rnd(110)}" fill="${f}"/>`;
    else { const y = (10 - i) * 21; art += `<path d="M0 ${y} Q50 ${y - 20 - rnd(50)} 100 ${y} T200 ${y} V200 H0z" fill="${f}"/>`; }
  }
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="600" height="600"><rect width="200" height="200" fill="${col[0]}"/>${art}</svg>`)}`;
}
function sleeveHues(s) { const n = seedOf(s), hue = (n % 24) * 15; return { hue, hue2: (hue + [65, 150, 200, 290][(n >>> 8) % 4]) % 360 }; }

// Songs from Jamendo have ids that start with jam-. Everything else is in your library.
export const remote = s => s.id.startsWith('jam-');
export const streamURL = (s, small) => remote(s) ? `/api/jamendo/stream?${new URLSearchParams({ id: s.id })}` : `/api/nd/stream?${new URLSearchParams(small ? { id: s.id, format: 'mp3', maxBitRate: 64 } : { id: s.id, format: 'raw' })}`;
export const coverURL = (id, size) => id.startsWith('jam-') ? `/api/jamendo/cover?${new URLSearchParams({ id })}` : `/api/nd/getCoverArt?${new URLSearchParams({ id, size })}`;
const noCover = new Set();
export function cover(s, size = 160) {
  const img = h('img', { alt: '', loading: 'lazy', decoding: 'async', class: 'cover', width: 48, height: 48 });
  const own = () => { noCover.add(s.cover); img.onerror = null; img.src = sleeve(s); };
  if (!s.cover || noCover.has(s.cover)) own(); else { img.onerror = own; img.src = coverURL(s.cover, size); }
  return img;
}
export function loadCover(s, size = 600) {
  return new Promise(done => {
    const img = new Image(); let own = !s.cover || noCover.has(s.cover);
    img.onload = () => done({ img, own });
    img.onerror = () => { if (own) return done({ img: null, own }); noCover.add(s.cover); own = true; img.src = sleeve(s); };
    img.src = own ? sleeve(s) : coverURL(s.cover, size);
  });
}

// Take the strongest two hues from the cover. Lightness is fixed in the CSS, so text always stays readable.
export function huesOf({ img, own }, s) {
  if (own || !img) return { ...sleeveHues(s), chroma: 1 };
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, 32, 32);
  const px = g.getImageData(0, 0, 32, 32).data, bins = new Float32Array(36); let total = 0;
  const lin = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  for (let i = 0; i < px.length; i += 4) {
    const r = lin(px[i]), gr = lin(px[i + 1]), b = lin(px[i + 2]);
    const l = Math.cbrt(.4122214708 * r + .5363325363 * gr + .0514459929 * b), m = Math.cbrt(.2119034982 * r + .6806995451 * gr + .1073969566 * b), q = Math.cbrt(.0883024619 * r + .2817188376 * gr + .6299787005 * b);
    const A = 1.9779984951 * l - 2.428592205 * m + .4505937099 * q, B = .0259040371 * l + .7827717662 * m - .808675766 * q;
    const ch = Math.hypot(A, B); if (ch < .03) continue;
    bins[Math.floor(((Math.atan2(B, A) * 180 / Math.PI + 360) % 360) / 10) % 36] += ch; total += ch;
  }
  const w = i => bins[i] + .5 * (bins[(i + 1) % 36] + bins[(i + 35) % 36]);
  const idx = [...bins.keys()].sort((a, b) => w(b) - w(a)), top = idx[0];
  const second = idx.find(i => { const d = Math.abs(i - top); return Math.min(d, 36 - d) >= 5 && w(i) > w(top) * .12; });
  return { hue: top * 10 + 5, hue2: second == null ? (top * 10 + 60) % 360 : second * 10 + 5, chroma: Math.min(1, total / 30) };
}
export function setHues({ hue, hue2, chroma }) {
  const st = document.documentElement.style;
  st.setProperty('--h', hue); st.setProperty('--h2', hue2); st.setProperty('--k', chroma);
  requestAnimationFrame(() => { const m = $('meta[name=theme-color]'); m.content = `oklch(.42 ${.12 * chroma} ${hue})`; });
}
