import { $, h, icon, iconButton, toast, get, post, nd, tidy, unique, time, plural, size, cover, loadCover, coverURL, streamURL, remote, huesOf, setHues, ApiError } from './ui.js';
import { analyse, Ring } from './ring.js';
import { addView, saveSong, setup, stopPreview } from './add.js';
import { forYou, makeMixes, mosaic, youtubeView } from './foryou.js';
import { openWrapped } from './wrapped.js';

// Two players take turns: while one plays, the other loads the next song, so albums run on without a gap.
let audio = $('#audio'), spare = audio.cloneNode();
const view = $('#view');
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem('lathe.' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('lathe.' + k, JSON.stringify(v)); } catch { /* storage is full or off */ } } };
const S = { user: '', me: {}, queue: [], at: -1, shuffle: store.get('shuffle', false), repeat: store.get('repeat', 'off'), songs: null, tab: 'foryou', panel: 'ring', lyrics: null, resume: 0 };
const now = () => S.queue[S.at];

/* ---------- play history: counted here, kept on the server ---------- */
const newId = () => [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
let play = null, lastPos = 0, lastWall = 0, sending = false;
function beginPlay(s) {
  endPlay(); lastPos = audio.currentTime || 0; lastWall = Date.now();
  play = { id: newId(), user: S.user, songId: s.id, title: s.title, artist: s.artist, album: s.album, cover: s.cover, started: Math.floor(Date.now() / 1000), offset: -new Date().getTimezoneOffset(), heard: 0, need: Math.min(30, (s.duration || 60) / 2), counted: false };
}
function hear() {
  if (!play) return;
  const p = audio.currentTime, w = Date.now(), step = p - lastPos;
  if (step > 0 && step <= (w - lastWall) / 1000 * 1.25 + .6) play.heard += step; // a bigger step is a seek
  lastPos = p; lastWall = w;
  if (!play.counted && play.heard >= play.need) {
    play.counted = true; keep(); flush();
    if (!remote({ id: play.songId })) nd('scrobble', { id: play.songId, time: play.started * 1000, submission: true }).catch(() => {});
  } else if (play.counted && play.heard - (play.kept || 0) > 10) keep();
}
function keep() { const q = store.get('plays', {}); play.kept = play.heard; const { heard, need, counted, kept, ...p } = play; q[p.id] = { ...p, seconds: Math.max(1, Math.round(heard)) }; store.set('plays', q); }
function endPlay() { if (play?.counted) { keep(); play = null; flush(); } play = null; }
async function flush(leaving) {
  if (sending && !leaving) return;
  const q = store.get('plays', {}), mine = Object.values(q).filter(p => p.user === S.user); if (!mine.length) return;
  sending = true;
  try {
    await post('/api/plays', { plays: mine }, { keepalive: !!leaving && mine.length < 100 });
    const left = store.get('plays', {}); // drop only what the server has in full
    for (const p of mine) if (left[p.id]?.seconds === p.seconds) delete left[p.id];
    store.set('plays', left);
  } catch { /* offline: they stay here until next time */ } finally { sending = false; }
}
addEventListener('online', () => flush());
document.addEventListener('visibilitychange', () => { if (document.hidden && play?.counted) { hear(); keep(); } flush(document.hidden); saveQueue(); });

/* ---------- playback ---------- */
function saveQueue() { if (S.at < 0) return; const from = Math.max(0, S.at - 100), t = S.resume || audio.currentTime || 0; store.set('queue', { user: S.user, songs: S.queue.slice(from, from + 400), at: S.at - from, t }); preloadNext(); }
// Keeps the song playing and fills Up next with songs like it.
async function radio(s) {
  if (!s) return; P.rad.disabled = true;
  try {
    let like = [];
    if (!remote(s)) try { like = ((await nd('getSimilarSongs', { id: s.id, count: 50 })).similarSongs?.song || []).map(tidy); } catch { /* falls back below */ }
    // Navidrome only suggests songs when it has Last.fm, so otherwise use the same artist or a shared genre.
    if (like.length < 20) {
      const seen = new Set([s.id, ...like.map(x => x.id)]), g = new Set(s.genres.map(x => x.toLowerCase()));
      like.push(...mix((await allSongs()).filter(x => !seen.has(x.id) && ((s.artist && x.artist === s.artist) || x.genres.some(y => g.has(y.toLowerCase()))))));
    }
    like = like.filter(x => x.id !== s.id).slice(0, 50);
    if (!like.length) return toast(`Nothing in your library sounds like ${s.title} yet.`);
    if (s !== now()) return;
    S.queue = [...S.queue.slice(0, S.at + 1), ...like]; saveQueue(); if (S.panel === 'queue') panel();
    toast(`Up next: ${plural(like.length, 'song')} like ${s.title}.`);
  } catch (e) { toast(e.message); } finally { P.rad.disabled = false; }
}
const mix = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
export function playList(songs, i = 0, shuffled = S.shuffle) {
  if (!songs.length) return;
  if (shuffled) { const first = songs[i], rest = songs.filter((_, j) => j !== i); songs = [first, ...mix(rest)]; i = 0; }
  S.queue = [...songs]; start(i);
}
function start(i, autoplay = true, t = 0) {
  endPlay(); S.at = i; const s = now(); S.resume = t;
  // Phones often don't load the waiting player at all, and starting it then can stall, so swap only when it's ready.
  if (autoplay && !t && spare.dataset.id === s.id && spare.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
    const was = audio; audio = spare; spare = was; audio.volume = was.volume; was.pause();
    // A phone in the background may refuse to start the other player; then load the song in this one as before.
    audio.play().catch(() => {
      if (audio.dataset.id !== s.id || now() !== s) return;
      spare = audio; audio = was; unload(spare); audio.src = streamURL(s); audio.dataset.id = s.id;
      audio.play().catch(e => { if (e.name === 'NotAllowedError') toast('Press play to start.'); }); preloadNext();
    });
  } else {
    audio.src = streamURL(s); audio.dataset.id = s.id;
    if (t) audio.addEventListener('loadedmetadata', () => { audio.currentTime = t; S.resume = 0; lastPos = t; }, { once: true });
    if (autoplay) audio.play().catch(e => { if (e.name === 'NotAllowedError') toast('Press play to start.'); });
  }
  if (autoplay) { beginPlay(s); if (!remote(s)) nd('scrobble', { id: s.id, submission: false }).catch(() => {}); }
  showSong(s); saveQueue();
}
function unload(a) { a.pause(); a.removeAttribute('src'); delete a.dataset.id; a.load(); }
function preloadNext() {
  const n = S.repeat === 'one' ? null : S.queue[S.at + 1] || (S.repeat === 'all' ? S.queue[0] : null);
  if (!n || n === now() || navigator.connection?.saveData) return spare.dataset.id && unload(spare);
  if (spare.dataset.id !== n.id) { spare.dataset.id = n.id; spare.src = streamURL(n); }
}
function toggle() {
  if (S.at < 0) return;
  if (!audio.paused) return audio.pause();
  if (audio.error) return start(S.at, true, audio.currentTime);
  if (!play) beginPlay(now());
  audio.play().catch(() => toast("Couldn't play this song."));
}
function next(auto) {
  if (auto && S.repeat === 'one') return start(S.at);
  if (S.at + 1 < S.queue.length) return start(S.at + 1);
  if (S.repeat === 'all' || !auto) { if (S.queue.length) start(0); } else { endPlay(); paint(); }
}
function prev() { if (audio.currentTime > 4 || S.at < 1) seek(0); else start(S.at - 1); }
function seek(t) { if (S.at < 0) return; const d = length(); audio.currentTime = Math.max(0, Math.min(t, d - .25)); lastPos = audio.currentTime; lastWall = Date.now(); paint(); ring.wake(); }
const length = () => (isFinite(audio.duration) && audio.duration) || now()?.duration || 0;
function addNext(s) { if (S.at < 0) return playList([s]); S.queue.splice(S.at + 1, 0, s); toast(`${s.title} plays next.`); if (S.panel === 'queue') panel(); saveQueue(); }

const live = f => e => { if (e.target === audio) f(e); };
for (const a of [audio, spare]) {
  a.addEventListener('play', live(() => { stopPreview(); document.querySelector('.screen')?.replaceChildren(); }));
  a.addEventListener('timeupdate', live(() => { hear(); paint(); }));
  a.addEventListener('ended', live(() => { hear(); next(true); }));
  for (const e of ['play', 'pause', 'loadedmetadata']) a.addEventListener(e, live(() => {
    if (e === 'play') { lastPos = audio.currentTime; lastWall = Date.now(); }
    if (e === 'pause' && play?.counted) { keep(); flush(); }
    paint(); ring.wake(); if (e === 'pause') saveQueue();
  }));
  a.addEventListener('error', live(() => { if (S.at >= 0) { toast(`Couldn't play ${now().title}. Check your connection, then press play.`); paint(); } }));
}

async function star(s) {
  s.starred = !s.starred;
  for (const x of [...(S.songs || []), ...S.queue]) if (x.id === s.id) x.starred = s.starred;
  drawHeart(); document.querySelectorAll(`.row[data-id="${CSS.escape(s.id)}"]`).forEach(r => r.classList.toggle('loved', s.starred));
  try { await nd(s.starred ? 'star' : 'unstar', { id: s.id }); } catch (e) { s.starred = !s.starred; drawHeart(); toast(e.message); }
}

/* ---------- player ---------- */
const P = {};
function buildPlayer() {
  P.canvas = h('canvas', { 'aria-hidden': 'true' }); P.art = h('div', { class: 'art' });
  P.title = h('h2'); P.by = h('p', { class: 'by' }); P.t = h('span'); P.d = h('span');
  P.range = h('input', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Position in song', class: 'sr', oninput: () => seek(P.range.value / 1000 * length()) });
  P.play = h('button', { type: 'button', class: 'playbtn', onclick: toggle });
  P.shuffle = iconButton('shuffle', 'Shuffle', () => {
    S.shuffle = !S.shuffle; store.set('shuffle', S.shuffle);
    if (S.shuffle && S.at >= 0) S.queue = [...S.queue.slice(0, S.at + 1), ...mix(S.queue.slice(S.at + 1))];
    modes(); preloadNext(); if (S.panel === 'queue') panel();
  });
  P.repeat = iconButton('repeat', 'Repeat', () => { S.repeat = { off: 'all', all: 'one', one: 'off' }[S.repeat]; store.set('repeat', S.repeat); modes(); preloadNext(); });
  P.heart = iconButton('heartline', 'Favourite', () => now() && star(now()));
  P.off = iconButton('download', 'Save offline', async () => {
    const s = now(); if (!s) return; if (!('caches' in window)) return noCache();
    P.off.disabled = true; try { if (kept()[s.id]) await dropOffline([s]); else await saveOffline([s]); } finally { P.off.disabled = false; drawOffline(); }
  });
  P.save = h('button', { type: 'button', class: 'txt solid', hidden: true, onclick: () => saveSong(now(), P.save) });
  P.lyr = h('button', { type: 'button', class: 'txt', onclick: () => setPanel('lyrics') }, 'Lyrics');
  P.que = h('button', { type: 'button', class: 'txt', onclick: () => setPanel('queue') }, 'Up next');
  P.rad = h('button', { type: 'button', class: 'txt', onclick: () => radio(now()) }, 'Radio');
  P.vol = h('input', { type: 'range', min: 0, max: 100, value: store.get('vol', 100), 'aria-label': 'Volume', class: 'vol', oninput: () => { audio.volume = spare.volume = (P.vol.value / 100) ** 2; store.set('vol', +P.vol.value); } });
  audio.volume = spare.volume = (P.vol.value / 100) ** 2;
  P.panel = h('div', { class: 'panel', hidden: true });
  P.disc = h('div', { class: 'disc' }, P.art, P.canvas);
  $('#player').append(
    h('div', { class: 'top' }, iconButton('down', 'Close player', () => history.back(), 'closer'), P.vol),
    h('div', { class: 'stage' }, P.disc, P.panel),
    h('div', { class: 'info' }, h('div', { class: 'names' }, P.title, P.by), P.save, P.off, P.heart),
    h('div', { class: 'clock' }, P.t, P.range, P.d),
    h('div', { class: 'controls' }, P.shuffle, iconButton('prev', 'Previous', prev), P.play, iconButton('next', 'Next', () => next()), P.repeat),
    h('div', { class: 'extras' }, P.lyr, P.que, P.rad));
}
let preview = null;
buildPlayer();
const ring = new Ring(P.canvas, { position: () => ({ t: S.resume || audio.currentTime || 0, d: length() }), playing: () => !audio.paused, seek: f => seek(f * length()), preview: f => { preview = f; paint(); } });
function modes() {
  P.shuffle.setAttribute('aria-pressed', S.shuffle); P.repeat.setAttribute('aria-pressed', S.repeat !== 'off');
  P.repeat.classList.toggle('one', S.repeat === 'one'); P.repeat.title = { off: 'Repeat is off', all: 'Repeating the queue', one: 'Repeating this song' }[S.repeat]; P.repeat.setAttribute('aria-label', P.repeat.title);
}
function drawOffline() {
  const s = now(), on = !!s && !!kept()[s.id], label = on ? 'Saved offline. Remove from this device' : 'Save offline';
  P.off.hidden = !!s && remote(s); P.off.setAttribute('aria-pressed', on); P.off.setAttribute('aria-label', label); P.off.title = label;
}
function drawHeart() { const on = now()?.starred; P.heart.replaceChildren(icon(on ? 'heart' : 'heartline')); P.heart.setAttribute('aria-pressed', !!on); P.heart.hidden = !!now() && remote(now()); }

let job;
async function showSong(s) {
  document.body.classList.add('has-song'); $('#mini').hidden = false; document.title = `${s.title} · Lathe`;
  P.title.textContent = s.title; P.title.classList.toggle('long', s.title.length > 26); P.by.textContent = s.artist || 'Unknown artist'; drawHeart(); drawOffline();
  P.save.hidden = !remote(s) || !s.canSave || !S.me.canAdd; P.save.disabled = false; P.save.textContent = 'Download'; delete P.save.dataset.job;
  const mini = $('#mini'), btn = h('button', { type: 'button', class: 'ib', id: 'miniplay', onclick: toggle });
  mini.replaceChildren(h('button', { type: 'button', class: 'main', 'aria-label': `Open player: ${s.title}`, onclick: openPlayer }, cover(s), h('span', { class: 'names' }, h('b', {}, s.title), h('span', {}, s.artist || 'Unknown artist'))), btn);
  document.querySelectorAll('.row').forEach(r => r.classList.toggle('on', r.dataset.id === s.id));
  if (S.panel !== 'ring') panel();
  session(s); paint(); ring.set(null); job?.abort(); job = new AbortController(); const { signal } = job;
  const c = await loadCover(s); if (signal.aborted) return;
  if (c.img) { c.img.alt = ''; c.img.className = ''; P.art.replaceChildren(c.img); }
  setHues(huesOf(c, s)); ring.wake();
  // Let the song itself load first.
  await new Promise(r => setTimeout(r, 400)); if (signal.aborted) return;
  const data = await analyse(s, signal).catch(() => null); if (!signal.aborted && data) ring.set(data);
}
function paint() {
  const d = length(), t = preview != null ? preview * d : S.resume || audio.currentTime || 0, on = !audio.paused;
  P.t.textContent = time(t); P.d.textContent = time(d); if (document.activeElement !== P.range || on) P.range.value = d ? t / d * 1000 : 0; P.range.setAttribute('aria-valuetext', `${time(t)} of ${time(d)}`);
  if (P.on !== on || !P.play.firstChild) { P.on = on; P.play.replaceChildren(icon(on ? 'pause' : 'play')); P.play.setAttribute('aria-label', on ? 'Pause' : 'Play'); }
  const m = $('#miniplay'); if (m && m.dataset.on !== String(on)) { m.dataset.on = on; m.replaceChildren(icon(on ? 'pause' : 'play')); m.setAttribute('aria-label', on ? 'Pause' : 'Play'); }
  $('#mini').style.setProperty('--at', d ? t / d : 0);
  if (S.panel === 'lyrics' && S.lyrics?.synced) followLyrics(t);
  if ('mediaSession' in navigator && d) try { navigator.mediaSession.playbackState = on ? 'playing' : 'paused'; navigator.mediaSession.setPositionState({ duration: d, position: Math.min(t, d), playbackRate: 1 }); } catch { /* older browsers */ }
}
function session(s) {
  if (!('mediaSession' in navigator)) return;
  const src = s.cover ? new URL(coverURL(s.cover, 512), location).href : new URL('icon-512.png', location).href;
  navigator.mediaSession.metadata = new MediaMetadata({ title: s.title, artist: s.artist || 'Unknown artist', album: s.album, artwork: [{ src, sizes: '512x512' }] });
  const on = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch { /* not supported */ } };
  on('play', toggle); on('pause', toggle); on('nexttrack', () => next()); on('previoustrack', prev); on('seekto', e => seek(e.seekTime));
}

function setPanel(p) { S.panel = S.panel === p ? 'ring' : p; panel(); }
async function panel() {
  P.lyr.setAttribute('aria-pressed', S.panel === 'lyrics'); P.que.setAttribute('aria-pressed', S.panel === 'queue');
  P.panel.hidden = S.panel === 'ring'; P.disc.hidden = S.panel !== 'ring'; S.lyrics = null;
  if (S.panel === 'ring') return ring.wake();
  if (S.panel === 'queue') {
    const list = S.queue.slice(S.at + 1, S.at + 101);
    P.panel.replaceChildren(list.length ? h('div', { class: 'rows' }, list.map((s, i) => row(s, () => start(S.at + 1 + i), { remove: () => { S.queue.splice(S.at + 1 + i, 1); panel(); saveQueue(); } }))) : h('p', { class: 'empty' }, 'Nothing is queued. Use the add button on any song to play it next.'));
    return;
  }
  const s = now(); if (!s) return P.panel.replaceChildren(h('p', { class: 'empty' }, 'Play a song to see its lyrics.'));
  try {
    const all = remote(s) ? [] : (await nd('getLyricsBySongId', { id: s.id })).lyricsList?.structuredLyrics || [], here = () => s === now() && S.panel === 'lyrics'; let l = all.find(x => x.synced) || all[0];
    if (!l?.line?.length && here()) {
      P.panel.replaceChildren(h('p', { class: 'empty' }, 'Looking for lyrics online'));
      const f = (await get(`/api/lyrics?${new URLSearchParams({ title: s.title, artist: s.artist, album: s.album, duration: s.duration })}`)).lyrics; l = f && { synced: f.synced, line: f.lines, online: true };
    }
    if (!here()) return;
    if (!l?.line?.length) return P.panel.replaceChildren(h('p', { class: 'empty' }, 'No lyrics found for this song, on your server or online. To add your own, put an .lrc file with the same name next to it.'));
    const els = l.line.map(x => l.synced ? h('button', { type: 'button', class: 'line', onclick: () => seek(x.start / 1000) }, x.value || '♪') : h('p', { class: 'line plain' }, x.value));
    S.lyrics = { synced: l.synced, lines: l.line, els, cur: -1 }; P.panel.replaceChildren(h('div', { class: 'lyrics' }, els, l.online && h('p', { class: 'note' }, 'Lyrics from lrclib.net'))); P.panel.scrollTop = 0; paint();
  } catch (e) { P.panel.replaceChildren(h('p', { class: 'empty' }, e.message)); }
}
function followLyrics(t) {
  const L = S.lyrics, i = L.lines.findLastIndex(x => x.start <= t * 1000 + 150); if (i === L.cur) return;
  L.els[L.cur]?.classList.remove('now'); L.cur = i; const el = L.els[i]; if (!el) return;
  el.classList.add('now'); P.panel.scrollTo({ top: el.offsetTop - P.panel.clientHeight / 2 + 20, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/* ---------- library ---------- */
function row(s, onplay, { remove } = {}) {
  return h('div', { class: `row${s.starred ? ' loved' : ''}${now()?.id === s.id ? ' on' : ''}`, 'data-id': s.id },
    h('button', { type: 'button', class: 'main', onclick: onplay }, cover(s), h('span', { class: 'names' }, h('b', {}, s.title), h('span', {}, s.artist || 'Unknown artist')), h('span', { class: 'len' }, time(s.duration))),
    remove ? iconButton('close', `Remove ${s.title} from the queue`, remove) : iconButton('list', `Play ${s.title} next`, () => addNext(s)));
}
function songList(songs) {
  const box = h('div', { class: 'rows' }), more = h('button', { type: 'button', class: 'txt', onclick: () => grow() }, 'Show more songs'); let n = 0;
  const grow = () => { box.append(...songs.slice(n, n + 150).map((s, i) => { const at = n + i; return row(s, () => playList(songs, at)); })); n += 150; more.hidden = n >= songs.length; };
  grow(); return h('div', {}, box, more);
}
async function allSongs() {
  if (S.songs) return S.songs; const out = [];
  for (let o = 0; o < 20000; o += 500) { const r = (await nd('search3', { query: '', songCount: 500, songOffset: o, albumCount: 0, artistCount: 0 })).searchResult3?.song || []; out.push(...r.map(tidy)); if (r.length < 500) break; }
  return S.songs = unique(out);
}
const actions = (songs, download) => songs.length > 0 && h('div', { class: 'actions' }, h('button', { type: 'button', class: 'big', onclick: () => playList(songs, 0, false) }, 'Play'), h('button', { type: 'button', class: 'big quiet', onclick: () => playList(songs, Math.floor(Math.random() * songs.length), true) }, 'Shuffle'), download && downloadButton(songs));
const grid = items => h('div', { class: 'grid' }, items.map(x => h('button', { type: 'button', class: 'tile', onclick: x.open }, cover(x, 400), h('b', {}, x.title), h('span', {}, x.sub))));
const head = (title, sub, songs) => h('div', { class: 'head' }, iconButton('back', 'Back', () => history.back()), h('div', {}, h('h1', {}, title), sub && h('p', {}, sub)), actions(songs, true));

/* ---------- downloads: songs kept on this device for when there's no connection ---------- */
const kept = () => store.get('downloads', {});
const noCache = () => toast('Downloads need Lathe opened at its https:// address. Open that, then download.'); // browsers keep them only for https pages
async function saveOffline(songs, step = () => {}) {
  const c = await caches.open('lathe-songs'); navigator.storage?.persist?.().catch(() => {}); let n = 0, failed = 0;
  for (const s of songs) {
    step(++n); if (kept()[s.id]) continue;
    try {
      const r = await fetch(streamURL(s)); if (!r.ok) throw new Error();
      await c.put('/offline/' + s.id, r);
      for (const z of [160, 600]) if (s.cover) { const i = await fetch(coverURL(s.cover, z)).catch(() => null); if (i?.ok) await c.put(coverURL(s.cover, z), i); }
      store.set('downloads', { ...kept(), [s.id]: s });
    } catch (e) {
      if (e.name === 'QuotaExceededError') { toast('This device has no room for more downloads.'); return false; }
      failed++;
    }
  }
  toast(failed ? `Downloaded ${plural(songs.length - failed, 'song')}. ${plural(failed, 'song')} couldn't be downloaded; try again later.` : songs.length === 1 ? `${songs[0].title} plays without a connection now.` : `Downloaded ${plural(songs.length, 'song')}. They play without a connection.`);
  return true;
}
// ponytail: removing drops these songs even when another downloaded list has them too
async function dropOffline(songs) {
  const c = await caches.open('lathe-songs');
  for (const s of songs) { await c.delete('/offline/' + s.id); await Promise.all([160, 600].map(z => s.cover && c.delete(coverURL(s.cover, z)))); const k = kept(); delete k[s.id]; store.set('downloads', k); }
  toast(songs.length === 1 ? `Removed ${songs[0].title} from this device.` : `Removed ${plural(songs.length, 'song')} from this device.`);
}
function downloadButton(songs) {
  const mine = songs.filter(s => !remote(s)); if (!mine.length) return null;
  if (!('caches' in window)) return h('button', { type: 'button', class: 'big quiet', onclick: noCache }, 'Download');
  const b = h('button', { type: 'button', class: 'big quiet' }), all = () => { const k = kept(); return mine.every(s => k[s.id]); };
  const label = () => { b.textContent = all() ? 'Remove download' : 'Download'; b.disabled = false; drawOffline(); };
  b.onclick = async () => { b.disabled = true; if (all()) await dropOffline(mine); else await saveOffline(mine, n => { b.textContent = `Downloading ${n} of ${mine.length}`; }); label(); };
  label(); return b;
}

function totals(songs, searching) {
  if (searching) return `${plural(songs.length, 'song')} found`;
  const mins = Math.round(songs.reduce((n, s) => n + s.duration, 0) / 60), artists = new Set(songs.map(s => s.artist.toLowerCase()).filter(Boolean)).size;
  const long = mins < 60 ? plural(mins, 'minute') : `${Math.floor(mins / 60).toLocaleString()} hr ${mins % 60} min`;
  return `${plural(songs.length, 'song')}${artists ? ` by ${plural(artists, 'artist')}` : ''}, ${long}, ${size(songs.reduce((n, s) => n + s.size, 0))}`;
}
const VIEWS = {
  async foryou() {
    S.me = await get('/api/me'); const songs = await allSongs();
    const page = await forYou({ songs, me: S.me, go, playList, refresh: () => S.tab === 'foryou' && shown === 'foryou' && redraw(), update: me => { S.me = me; redraw(); }, list: (some, all) => h('div', { class: 'rows' }, some.map(s => row(s, () => playList(all, all.indexOf(s), false)))) });
    const s = now(); if (s && audio.paused) page.prepend(h('section', {}, h('h2', {}, 'Continue listening'), h('p', { class: 'note' }, `Paused at ${time(S.resume || audio.currentTime)} of ${time(length())}`), h('div', { class: 'rows' }, row(s, toggle))));
    return page;
  },
  async mix(id) {
    const m = makeMixes(await allSongs(), await get('/api/taste')).find(x => x.id === id); if (!m) return h('div', { class: 'empty' }, h('p', {}, "This mix has changed. There's a new set on For you."), h('button', { type: 'button', class: 'big', onclick: () => go('foryou') }, 'Open For you'));
    const save = h('button', { type: 'button', class: 'big quiet', onclick: async () => { save.disabled = true; try { await post('/api/playlist', { name: `${m.title}, ${new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`, songs: m.songs.map(s => s.id) }); toast('Saved to your playlists.'); } catch (e) { save.disabled = false; toast(e.message); } } }, 'Save as playlist');
    const top = head(m.title, m.sub, m.songs); top.querySelector('.actions').append(save); return h('div', {}, top, songList(m.songs));
  },
  youtube(q) { return youtubeView(q, () => audio.pause()); },
  async add() { S.me = await get('/api/me'); return addView(S.me, { go, row: s => row(s, () => playList([s], 0, false)) }); },
  async songs() {
    const all = await allSongs();
    if (!all.length) return h('div', { class: 'empty' }, h('p', {}, "There's no music yet. Add some from this device, or find free music online."), h('button', { type: 'button', class: 'big', onclick: () => go('add') }, 'Add music'));
    const list = h('div'), find = h('input', { type: 'search', placeholder: 'Search your music', 'aria-label': 'Search', id: 'find' }), order = store.get('order', 'new');
    const sort = h('select', { 'aria-label': 'Sort songs' }, [['new', 'Newest first'], ['title', 'By title'], ['artist', 'By artist']].map(([v, t]) => h('option', { value: v, selected: v === order }, t)));
    const fold = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const draw = () => {
      const words = fold(find.value).split(/\s+/).filter(Boolean), by = { new: (a, b) => b.created.localeCompare(a.created) || a.title.localeCompare(b.title), title: (a, b) => a.title.localeCompare(b.title), artist: (a, b) => (a.artist || '\uffff').localeCompare(b.artist || '\uffff') || a.album.localeCompare(b.album) || a.track - b.track }[sort.value];
      const hits = all.filter(s => { const t = fold(`${s.title} ${s.artist} ${s.album}`); return words.every(w => t.includes(w)); }).sort(by);
      list.replaceChildren(...[h('p', { class: 'count' }, totals(hits, words.length)), !words.length && actions(hits), hits.length ? songList(hits) : h('p', { class: 'empty' }, `Nothing matches "${find.value}".`)].filter(Boolean));
    };
    find.oninput = draw; sort.onchange = () => { store.set('order', sort.value); draw(); }; draw();
    return h('div', {}, h('div', { class: 'find' }, find, sort), list);
  },
  async albums() {
    const out = []; for (let o = 0; o < 5000; o += 500) { const r = (await nd('getAlbumList2', { type: 'newest', size: 500, offset: o })).albumList2?.album || []; out.push(...r); if (r.length < 500) break; }
    const real = out.filter(a => !/^\[unknown album\]$/i.test(a.name));
    return real.length ? grid(real.map(a => ({ title: a.name, artist: a.artist, sub: a.artist, cover: a.coverArt, open: () => go('album', a.id) }))) : h('p', { class: 'empty' }, "None of your songs have album tags yet. They're all under Songs.");
  },
  async artists() {
    const map = new Map(); for (const s of await allSongs()) if (s.artist) { const a = map.get(s.artist.toLowerCase()) || { name: s.artist, first: s, n: 0 }; a.n++; map.set(s.artist.toLowerCase(), a); }
    const a = [...map.values()].sort((x, y) => x.name.localeCompare(y.name));
    return a.length ? grid(a.map(x => ({ title: x.name, sub: plural(x.n, 'song'), cover: x.first.cover, artist: '', open: () => go('artist', x.name) }))) : h('p', { class: 'empty' }, 'None of your songs name an artist yet.');
  },
  async favourites() {
    const s = unique(((await nd('getStarred2')).starred2?.song || []).map(tidy));
    return s.length ? h('div', {}, actions(s, true), songList(s)) : h('p', { class: 'empty' }, 'Tap the heart on a song in the player and it shows up here.');
  },
  async playlists() {
    const p = (await nd('getPlaylists')).playlists?.playlist || [];
    return p.length ? grid(p.map(x => ({ title: x.name, artist: 'playlist', sub: plural(x.songCount, 'song'), cover: x.songCount ? x.coverArt : '', open: () => go('playlist', x.id) }))) : h('p', { class: 'empty' }, 'Playlists you make in Navidrome show up here.');
  },
  downloads() {
    const s = Object.values(kept());
    return s.length ? h('div', {}, h('p', { class: 'count' }, totals(s)), actions(s), songList(s)) : h('p', { class: 'empty' }, 'Download an album, artist, playlist or mix to play it without a connection.');
  },
  async album(id) { const a = (await nd('getAlbum', { id })).album, s = unique((a.song || []).map(tidy)); return h('div', {}, head(a.name, a.artist, s), songList(s)); },
  async artist(name) { const s = (await allSongs()).filter(x => x.artist.toLowerCase() === name.toLowerCase()); return h('div', {}, head(name, plural(s.length, 'song'), s), songList(s)); },
  async playlist(id) { const p = (await nd('getPlaylist', { id })).playlist, s = (p.entry || []).map(tidy); return h('div', {}, head(p.name, plural(s.length, 'song'), s), songList(s)); },
};
const TABS = [['foryou', 'For you'], ['songs', 'Songs'], ['albums', 'Albums'], ['artists', 'Artists'], ['favourites', 'Favourites'], ['playlists', 'Playlists'], ['downloads', 'Downloads']];
let turn = 0, shown = '';
async function show(name, arg) {
  const mine = ++turn; shown = name + (arg || ''); if (TABS.some(t => t[0] === name) || name === 'add') S.tab = name; if (name !== 'add') stopPreview();
  $('#tabs').replaceChildren(...TABS.map(([k, t]) => h('button', { type: 'button', 'aria-current': S.tab === k ? 'page' : null, onclick: () => go(k) }, t)));
  $('#tabs').querySelector('[aria-current]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  view.setAttribute('aria-busy', 'true'); let el;
  try { el = await VIEWS[name](arg); } catch (e) { if (e.status === 401) return; console.error(e); el = h('div', { class: 'empty' }, h('p', {}, e instanceof ApiError ? e.message : 'Something went wrong showing this page.'), h('button', { type: 'button', class: 'big', onclick: () => show(name, arg) }, 'Try again')); }
  if (mine !== turn) return; view.removeAttribute('aria-busy'); view.replaceChildren(el); view.scrollTop = 0;
}
async function redraw() { const y = view.scrollTop; await show(S.tab); view.scrollTop = y; }
function go(name, arg) { history.pushState({ name, arg }, ''); return show(name, arg); }
addEventListener('popstate', e => {
  const st = e.state || { name: 'foryou' }; document.body.classList.toggle('open', !!st.player); wrap.hide(!!st.wrapped);
  if (st.player || st.wrapped) return; const key = st.name + (st.arg || ''); if (key !== shown || !view.firstChild) show(st.name, st.arg);
});
const layer = extra => { const st = history.state || { name: 'foryou' }; history.pushState({ ...st, ...extra }, ''); };
function openPlayer() { if (document.body.classList.contains('open')) return; layer({ player: true }); document.body.classList.add('open'); ring.wake(); }

/* ---------- adding music ---------- */
$('#open-add').append(icon('add')); $('#open-add').onclick = () => { if (S.tab !== 'add') go('add'); };
setup({ pause: () => audio.pause(), changed: async () => { S.songs = null; if (S.tab !== 'add') return shown === S.tab ? redraw() : null; try { toast(`Your library now has ${plural((await allSongs()).length, 'song')}.`); } catch { /* shown when the library opens */ } } });

/* ---------- Wrapped ---------- */
const wrap = { hide(keepOpen) { const w = $('#wrapped'); if (!keepOpen && !w.hidden) { w.hidden = true; w.replaceChildren(); $('#open-wrapped').focus(); } } };
$('#open-wrapped').onclick = async () => { if (play?.counted) { hear(); keep(); } layer({ wrapped: true }); await flush(); openWrapped($('#wrapped'), { user: S.user, close: () => history.back() }); };

/* ---------- keys, sign-in, start ---------- */
addEventListener('keydown', e => {
  if (!$('#wrapped').hidden || $('#app').hidden || e.metaKey || e.ctrlKey || e.altKey) return;
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName);
  if (e.key === '/' && !typing) { e.preventDefault(); (shown === 'songs' ? Promise.resolve() : go('songs')).then(() => $('#find')?.focus()); }
  if (typing || (e.key === ' ' && e.target.closest('button,[role=button]'))) return;
  if (e.key === ' ') { e.preventDefault(); toggle(); }
  if (e.key === 'ArrowRight') seek(audio.currentTime + 10); if (e.key === 'ArrowLeft') seek(audio.currentTime - 10);
});
// After a mouse click, let Space control playback rather than pressing the same button again.
document.addEventListener('click', e => { if (e.detail > 0) e.target.closest('button')?.blur(); });
addEventListener('signedout', () => { audio.pause(); $('#app').hidden = true; $('#login').hidden = false; });
$('#login').onsubmit = async e => {
  e.preventDefault(); const f = e.target, b = f.querySelector('button'); b.disabled = true; $('#login-error').textContent = '';
  try { S.user = (await post('/api/login', { user: f.user.value, password: f.password.value })).user; f.password.value = ''; enter(); } catch (x) { $('#login-error').textContent = x.message; } finally { b.disabled = false; }
};
function enter(offline) {
  const first = offline ? 'downloads' : 'foryou'; store.set('user', S.user);
  $('#login').hidden = true; $('#app').hidden = false; S.songs = null; modes(); paint(); history.replaceState({ name: first }, ''); show(first); flush();
  const q = store.get('queue'); if (S.at < 0 && q?.user === S.user && q.songs?.[q.at]) { S.queue = q.songs; start(q.at, false, q.t); }
}
(async () => {
  try { S.user = (await get('/api/me')).user; enter(); }
  catch (e) {
    // No connection: still play what's on this device.
    if (e.status === 0 && store.get('user') && Object.keys(kept()).length) { S.user = store.get('user'); toast("Can't reach your server, so only downloads play."); return enter(true); }
    $('#login').hidden = false; if (e.status !== 401) $('#login-error').textContent = e.message;
  }
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
