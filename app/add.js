// The Add music page: send songs from this device, or find openly licensed music and save it to the server.
import { connect } from './foryou.js';
import { h, iconButton, get, post, nd, time, size, plural, toast } from './ui.js';

const KINDS = ['.mp3', '.flac', '.m4a', '.ogg', '.opus', '.wav'];
const files = [];            // everything sent from this device since the app opened
let busy = false, known = new Map(), timer, preview = null, last = { q: '' };
let changed = () => {}, pauseMain = () => {};
export function setup(o) { changed = o.changed; pauseMain = o.pause; }
export function stopPreview() { if (preview) { preview.audio.pause(); preview.audio.removeAttribute('src'); preview.done(); preview = null; } }

/* ---------- from this device ---------- */
const box = h('div', { class: 'jobs' }), summary = h('p', { class: 'note', role: 'status' });
function fileRow(f) { f.bar = h('i'); f.note = h('span', {}, 'Waiting'); f.el = h('div', { class: 'job' }, h('b', {}, f.file.name), f.note, f.bar); return f.el; }
function mark(f, state, text) { f.state = state; f.el.dataset.state = state; f.note.textContent = text; tally(); }
function tally() {
  const n = s => files.filter(f => f.state === s).length, left = n('waiting') + n('working');
  summary.textContent = !files.length ? '' : left ? `Sending ${plural(files.length, 'song')}. ${left} to go, so keep Lathe open.` : [n('added') && `${plural(n('added'), 'song')} added.`, n('have') && `${n('have')} already in your library.`, n('failed') && `${n('failed')} couldn't be added.`].filter(Boolean).join(' ');
}
function queue(list) {
  let skipped = 0;
  for (const file of list) {
    if (file.name.startsWith('._')) continue;
    if (!KINDS.some(k => file.name.toLowerCase().endsWith(k))) { skipped++; continue; }
    const f = { file, state: 'waiting' }; files.push(f); box.prepend(fileRow(f));
  }
  if (skipped) toast(`Skipped ${plural(skipped, 'file')} that Lathe can't play.`);
  tally(); pump();
}
async function pump() {
  if (busy) return; busy = true; let fresh = false, f;
  while ((f = files.find(x => x.state === 'waiting'))) {
    mark(f, 'working', 'Sending');
    try { const r = await send(f); fresh ||= r === 'added'; mark(f, r, r === 'added' ? 'Added' : 'Already in your library'); }
    catch (e) { mark(f, 'failed', e.message); if (e.stop) for (const x of files) if (x.state === 'waiting') mark(x, 'failed', 'Not sent'); }
    f.file = null;
  }
  busy = false;
  if (fresh) { try { await post('/api/scan', {}); } catch { /* Navidrome also looks by itself */ } settle(); }
}
function send(f) {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest(); x.open('POST', `/api/upload?${new URLSearchParams({ name: f.file.name })}`);
    x.setRequestHeader('X-Lathe', 'upload'); x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = e => { f.bar.style.setProperty('--at', e.loaded / e.total); if (e.loaded === e.total) f.note.textContent = 'Saving'; };
    x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch { /* not JSON */ } if (x.status === 200) ok(d.result); else no(Object.assign(new Error(d.error || `The server answered with an error (${x.status}).`), { stop: x.status === 401 })); };
    x.onerror = () => no(new Error('The connection dropped. Choose it again to retry.')); x.send(f.file);
  });
}
// Wait for Navidrome to finish reading the new files, then refresh the library.
async function settle() {
  for (let i = 0; i < 60; i++) { await new Promise(r => setTimeout(r, 1500)); try { if (!(await nd('getScanStatus')).scanStatus.scanning) break; } catch { break; } }
  changed();
}

/* ---------- from the Internet Archive ---------- */
const active = j => j.state === 'waiting' || j.state === 'working';
const wording = j => ({ waiting: 'Waiting', working: j.size ? `${Math.min(99, Math.round(j.done / j.size * 100))}%` : 'Saving', added: 'Added', have: 'In your library', failed: 'Try again' })[j.state];
async function watch() {
  clearTimeout(timer); let list; try { list = (await get('/api/jobs')).jobs; } catch { timer = setTimeout(watch, 5000); return; }
  const were = [...known.values()].some(active); known = new Map(list.map(j => [j.id, j]));
  document.querySelectorAll('[data-job]').forEach(b => { const j = known.get(b.dataset.job); if (!j) return; b.textContent = wording(j); b.disabled = j.state !== 'failed'; b.title = j.error; if (j.state === 'failed' && b.dataset.told !== j.id) { b.dataset.told = j.id; toast(j.error); } });
  if (list.some(active)) timer = setTimeout(watch, 1200); else if (were) settle();
}
async function save(it, tracks, buttons) {
  buttons.forEach(b => { b.disabled = true; b.textContent = 'Waiting'; });
  try {
    const ids = (await post('/api/find/save', { id: it.id, files: tracks.map(t => t.file) })).jobs; ids.forEach((id, i) => { if (buttons[i]) buttons[i].dataset.job = id; });
    ids.forEach(id => known.set(id, { id, state: 'waiting' })); watch();
  } catch (e) { buttons.forEach(b => { b.disabled = false; b.textContent = 'Download'; }); toast(e.message); }
}
export const saveSong = (s, b) => save({ id: s.id }, [{ file: '' }], [b]);
function listen(t, b) {
  const same = preview?.button === b; stopPreview(); if (same) return;
  pauseMain(); const audio = new Audio(t.url); b.textContent = 'Stop';
  preview = { audio, button: b, done: () => { b.textContent = 'Listen'; } };
  audio.onended = stopPreview; audio.onerror = () => { if (preview?.audio === audio) { stopPreview(); toast("Couldn't play this one."); } };
  audio.play().catch(() => {});
}
function tracks(it, canAdd) {
  const get1 = it.tracks.map(t => h('button', { type: 'button', class: 'txt solid', disabled: !canAdd, onclick: e => save(it, [t], [e.currentTarget]) }, 'Download'));
  const all = h('button', { type: 'button', class: 'big', disabled: !canAdd, onclick: () => { all.disabled = true; save(it, it.tracks, get1); } }, `Download all ${it.tracks.length}`);
  return h('div', { class: 'tracks' },
    h('p', { class: 'note' }, it.licence, '. ', h('a', { href: it.page, target: '_blank', rel: 'noopener' }, 'See it on archive.org')),
    it.tracks.length > 1 && all,
    it.tracks.length ? it.tracks.map((t, i) => h('div', { class: 'track' }, h('span', { class: 'names' }, h('b', {}, t.title), h('span', {}, [t.seconds && time(t.seconds), t.size && size(t.size)].filter(Boolean).join(', '))),
      h('button', { type: 'button', class: 'txt', onclick: e => listen(t, e.currentTarget) }, 'Listen'), get1[i])) : h('p', { class: 'note' }, 'There are no MP3s in this one.'));
}
function results(items, canAdd) {
  if (!items.length) return h('p', { class: 'note' }, 'Nothing free matches that. Try fewer words, or a style such as "ambient" or "folk".');
  return h('div', { class: 'found' }, items.map(x => {
    const d = h('details', {}, h('summary', {}, h('span', { class: 'names' }, h('b', {}, x.title), h('span', {}, [x.artist, x.year].filter(Boolean).join(', ') || 'Unknown artist')))); let asked = false;
    d.addEventListener('toggle', async () => {
      if (!d.open) return stopPreview(); if (asked) return; asked = true; const wait = h('p', { class: 'note' }, 'Loading'); d.append(wait);
      try { wait.replaceWith(tracks(await get(`/api/find/item?${new URLSearchParams({ id: x.id })}`), canAdd)); } catch (e) { asked = false; wait.replaceWith(h('p', { class: 'note' }, e.message)); }
    });
    return d;
  }));
}

export function addView(me, { go, row }) {
  const { canAdd } = me;
  const pick = h('input', { type: 'file', multiple: true, accept: 'audio/*,' + KINDS.join(','), class: 'sr', id: 'pick', disabled: !canAdd, onchange: () => { queue(pick.files); pick.value = ''; } });
  const drop = h('div', { class: 'drop' }, pick, h('label', { for: 'pick', class: 'big' }, 'Choose songs'), h('p', { class: 'note' }, 'MP3, FLAC, M4A, OGG, Opus or WAV. On a laptop you can drop files here too.'));
  if (canAdd) { drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); }; drop.ondragleave = () => drop.classList.remove('over'); drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); queue(e.dataTransfer.files); }; }
  const q = h('input', { type: 'search', placeholder: 'Artist, song or style', 'aria-label': 'Search for music', value: last.q }), out = h('div', { class: 'sources', 'aria-live': 'polite' });
  const part = (title, note, url, draw) => {
    const wait = h('p', { class: 'note' }, 'Searching'), el = h('div', {}, h('h3', {}, title), h('p', { class: 'note' }, note), wait);
    get(url).then(d => wait.replaceWith(draw(d)), e => { wait.textContent = e.message; }); return el;
  };
  const search = text => {
    stopPreview(); last.q = text; const a = `?${new URLSearchParams({ q: text })}`;
    const songs = ({ songs: list }) => list.length ? h('div', { class: 'rows' }, list.slice(0, 15).map(x => { const el = row(x), b = h('button', { type: 'button', class: 'txt solid', disabled: !canAdd, onclick: () => saveSong(x, b) }, 'Download'); if (x.canSave) el.lastChild.replaceWith(b); return el; })) : h('p', { class: 'note' }, 'Nothing on Jamendo matches that.');
    out.replaceChildren(
      ...(me.youtube ? [h('div', {}, h('h3', {}, 'YouTube'), h('p', { class: 'note' }, "To play, in YouTube's own player."), h('button', { type: 'button', class: 'big quiet', onclick: () => go('youtube', text) }, `Search YouTube for "${text}"`))] : []),
      ...(me.jamendo ? [part('Jamendo', 'Independent artists. Tap a song to play it.', '/api/jamendo/search' + a, songs)] : []),
      part('Internet Archive', 'Recordings marked as free to share.', '/api/find' + a, d => results(d.items, canAdd)));
  };
  const form = h('form', { class: 'find', onsubmit: e => { e.preventDefault(); const text = q.value.trim(); if (text) search(text); } }, q, h('button', { class: 'big' }, 'Search'));
  if (last.q) search(last.q);
  const update = () => go('add');
  if ([...known.values()].some(active)) watch();
  return h('div', { class: 'add' },
    h('div', { class: 'head' }, iconButton('back', 'Back', () => history.back()), h('h1', {}, 'Add music')),
    !canAdd && h('p', { class: 'warn' }, "Lathe can't write to your Music folder yet, so adding songs is off. The README has the setup step."),
    h('section', {}, h('h2', {}, 'From this device'), drop, summary, box),
    h('section', {}, h('h2', {}, 'Find music'), h('p', { class: 'note' }, 'Downloads are songs their artists or uploaders share freely. For anything else, buy the files and send them from this device.'), form, out,
      !me.jamendo && connect('jamendo', update), !me.youtube && connect('youtube', update)));
}
