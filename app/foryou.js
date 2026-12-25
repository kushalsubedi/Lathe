// The For you page: mixes made from your own listening, plus new music and videos in the styles you choose.
import { h, iconButton, get, post, plural, cover, toast } from './ui.js';

/* ---------- making the mixes: plain functions, no page or network ---------- */
const day = 86400;
function random(seed) { // the same seed gives the same mix, so a mix stays put for a day
  let a = 0; for (const c of seed) a = Math.imul(a ^ c.codePointAt(0), 2654435761) >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const key = s => `${s.title}\n${s.artist}`.toLowerCase(), flat = s => s.toLowerCase().replace(/[\W_]+/gu, '') || s.toLowerCase();
function draw(list, weight, rnd, n) { // likelier songs come up more often and earlier
  return list.map(s => [Math.log(rnd() || 1e-9) / Math.max(weight(s), 1e-6), s]).sort((a, b) => b[0] - a[0]).slice(0, n).map(x => x[1]);
}
function spread(list) { // avoid the same artist twice in a row where possible
  const left = [...list], out = [];
  while (left.length) { const last = out.at(-1)?.artist, i = left.findIndex(s => !last || s.artist !== last); out.push(...left.splice(Math.max(i, 0), 1)); }
  return out;
}
export function partOfDay(d) { const t = d.getHours(); return t >= 5 && t < 12 ? 'morning' : t >= 12 && t < 17 ? 'afternoon' : t >= 17 && t < 22 ? 'evening' : 'night'; }

export function makeMixes(songs, taste, date = new Date()) {
  const now = date / 1000, stamp = date.toDateString(), heard = new Map(taste.songs.map(x => [key(x), x])), styles = taste.styles.map(flat);
  const of = s => heard.get(key(s)), byArtist = new Map(); let most = 1;
  for (const x of taste.songs) if (x.artist) { const a = x.artist.toLowerCase(), n = (byArtist.get(a) || 0) + x.plays; byArtist.set(a, n); most = Math.max(most, n); }
  for (const s of songs) if (s.starred && s.artist) { const a = s.artist.toLowerCase(), n = (byArtist.get(a) || 0) + 3; byArtist.set(a, n); most = Math.max(most, n); }
  const artist = s => (byArtist.get(s.artist.toLowerCase()) || 0) / most, inStyle = s => s.genres.some(g => styles.some(x => flat(g).includes(x)));
  // How much you seem to like a song: hearts, plays, its artist and your chosen styles. Songs heard today sit out.
  const liking = s => { const x = of(s); return (.25 + (s.starred ? 2 : 0) + Math.log1p(x?.recent || 0) + .4 * Math.log1p(x?.plays || 0) + 1.5 * artist(s) + (inStyle(s) ? 1.5 : 0)) * (x && now - x.last < day / 2 ? .15 : 1); };
  const out = [], add = (id, title, sub, list, least = 4) => { if (list.length >= least) out.push({ id, title, sub, songs: list }); };
  const pick = (id, list, w = liking, n = 30) => spread(draw(list, w, random(stamp + id), n));
  add('daily', 'Your daily mix', 'What you like, reshuffled every day', pick('daily', songs));
  add('repeat', 'On repeat', 'Your most played in the last 30 days', songs.filter(s => of(s)?.recent > 1).sort((a, b) => of(b).recent - of(a).recent).slice(0, 30));
  const part = partOfDay(date), names = { morning: 'Morning mix', afternoon: 'Afternoon mix', evening: 'Evening mix', night: 'Late night mix' };
  add('part', names[part], `What you usually play ${part === 'night' ? 'at night' : `in the ${part}`}`, pick('part' + part, songs.filter(s => of(s)?.[part]), s => of(s)[part] ** 1.5));
  add('missed', 'Been a while', "Favourites you haven't played in a month", pick('missed', songs.filter(s => { const x = of(s); return x ? (x.plays > 2 || s.starred) && now - x.last > 30 * day : false; })));
  add('unheard', 'Not played yet', 'Songs waiting for a first listen', pick('unheard', songs.filter(s => !of(s)), s => .3 + 1.5 * artist(s) + (inStyle(s) ? 1.5 : 0)));
  for (const [i, name] of taste.styles.entries()) add('style' + i, `${name} mix`, 'From your library', pick('style' + name, songs.filter(s => s.genres.some(g => flat(g).includes(styles[i])))));
  const fans = new Map(); for (const s of songs) if (s.artist) { const a = s.artist.toLowerCase(); (fans.get(a) || fans.set(a, []).get(a)).push(s); }
  for (const [a, own] of [...fans].filter(([a, l]) => l.length > 2 && byArtist.get(a) > 2).sort((x, y) => byArtist.get(y[0]) - byArtist.get(x[0])).slice(0, 3)) {
    const genres = new Set(own.flatMap(s => s.genres.map(flat))), near = songs.filter(s => s.artist.toLowerCase() !== a && s.genres.some(g => genres.has(flat(g))));
    add('artist' + a, `${own[0].artist} mix`, near.length ? 'With songs in the same style' : 'All from your library', spread([...pick('a' + a, own, liking, 15), ...pick('n' + a, near, liking, 10)]));
  }
  return out;
}

/* ---------- the page ---------- */
const STYLES = ['Pop', 'Rock', 'Indie', 'Lo-fi', 'Acoustic', 'Hip hop', 'Electronic', 'House', 'Ambient', 'Jazz', 'Classical', 'Folk', 'R&B', 'Metal', 'Nepali', 'Bollywood', 'Devotional', 'K-pop', 'Latin', 'Afrobeats'];
const SERVICES = {
  jamendo: { name: 'Jamendo', what: 'New songs in your styles from independent artists, to play and often to download.', url: 'https://devportal.jamendo.com', how: 'Create a free account, add an app, and copy its Client ID.', label: 'Client ID' },
  youtube: { name: 'YouTube', what: "Search and mixes that play in YouTube's own player.", url: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', how: 'Create a project, enable YouTube Data API v3, then make an API key under Credentials.', label: 'API key' },
};
export function connect(id, done) {
  const v = SERVICES[id], input = h('input', { 'aria-label': `${v.name} ${v.label}`, placeholder: v.label, autocomplete: 'off', spellcheck: 'false', required: true }), b = h('button', { class: 'big' }, 'Connect');
  return h('div', { class: 'connect' }, h('b', {}, `Connect ${v.name}`), h('p', { class: 'note' }, v.what), h('p', { class: 'note' }, v.how, ' ', h('a', { href: v.url, target: '_blank', rel: 'noopener' }, 'Get it here')),
    h('form', { class: 'find', onsubmit: async e => { e.preventDefault(); b.disabled = true; try { const me = await post('/api/connect', { service: id, key: input.value }); toast(`${v.name} is connected.`); done(me); } catch (x) { toast(x.message); b.disabled = false; } } }, input, b));
}
const tiles = list => h('div', { class: 'grid' }, list.map(x => h('button', { type: 'button', class: 'tile', onclick: x.open }, x.art, h('b', {}, x.title), h('span', {}, x.sub))));
// Four covers from the mix, so each one looks like what is in it.
export function mosaic(m) {
  const seen = new Set(), four = m.songs.filter(s => { const k = s.cover || key(s); return !seen.has(k) && seen.add(k); }).slice(0, 4);
  return four.length < 4 ? cover(four[0], 400) : h('span', { class: 'mosaic' }, four.map(s => cover(s, 200)));
}

export async function forYou({ songs, me, go, playList, list, refresh, update }) {
  const taste = await get('/api/taste'), mixes = makeMixes(songs, taste), page = h('div', { class: 'foryou' });
  page.append(h('section', {}, h('h2', {}, 'Your mixes'), mixes.length ? tiles(mixes.map(m => ({ art: mosaic(m), title: m.title, sub: m.sub, open: () => go('mix', m.id) }))) : h('p', { class: 'note' }, 'Mixes appear once you have at least 4 songs. Use the + button to add some.'),
    mixes.length > 0 && !taste.songs.length && h('p', { class: 'note' }, 'These get closer to your taste as you play and heart songs in Lathe.')));
  const chosen = new Set(taste.styles), own = h('input', { 'aria-label': 'Add another style', placeholder: 'Another style', maxlength: 40 }); let timer;
  const save = () => { clearTimeout(timer); timer = setTimeout(async () => { try { await post('/api/styles', { styles: [...chosen] }); if (page.isConnected) refresh(); } catch (e) { toast(e.message); } }, 1200); };
  const chips = h('div', { class: 'chips' }), paint = () => chips.replaceChildren(...[...new Set([...STYLES, ...chosen])].map(s => h('button', { type: 'button', class: 'chip', 'aria-pressed': chosen.has(s), onclick: e => {
    if (!chosen.delete(s)) { if (chosen.size >= 12) return toast('You can pick up to 12 styles.'); chosen.add(s); } e.currentTarget.setAttribute('aria-pressed', chosen.has(s)); save(); } }, s)));
  paint();
  const styles = h('section', {}, h('h2', {}, 'Your styles'), h('p', { class: 'note' }, 'Pick what you like. This shapes your mixes and everything below.'), chips,
    h('form', { class: 'find', onsubmit: e => { e.preventDefault(); const v = own.value.trim(); if (!v) return; if (chosen.size >= 12) return toast('You can pick up to 12 styles.'); chosen.add([...STYLES].find(s => s.toLowerCase() === v.toLowerCase()) || v); own.value = ''; paint(); save(); } }, own, h('button', { class: 'big quiet' }, 'Add')));
  const fresh = h('section', {}, h('h2', {}, 'New for you'));
  if (!me.jamendo) fresh.append(connect('jamendo', update));
  else if (!taste.styles.length) fresh.append(h('p', { class: 'note' }, 'Pick a style or two to get new songs here every day.'));
  else { const wait = h('p', { class: 'note' }, 'Finding songs'); fresh.append(wait); get('/api/jamendo/mix').then(({ songs: s }) => wait.replaceWith(...(s.length ? [h('p', { class: 'note' }, 'From Jamendo, new every day.'), h('div', { class: 'actions' }, h('button', { type: 'button', class: 'big', onclick: () => playList(s, 0, false) }, `Play all ${s.length}`)), list(s.slice(0, 12), s)] : [h('p', { class: 'note' }, 'Jamendo has nothing in these styles. Try adding a broader one, such as Pop or Folk.')])), e => { wait.textContent = e.message; }); }
  const tube = h('section', {}, h('h2', {}, 'YouTube mixes'));
  if (!me.youtube) tube.append(connect('youtube', update));
  else {
    const count = new Map(); for (const x of taste.songs) if (x.artist) count.set(x.artist, (count.get(x.artist) || 0) + x.plays);
    const top = [...count].sort((a, b) => b[1] - a[1]).slice(0, 4).map(x => x[0]), ideas = [...taste.styles.map(s => `${s} mix`), ...top.map(a => `${a} mix`)].slice(0, 12);
    tube.append(ideas.length ? tiles(ideas.map(q => ({ art: cover({ title: q, artist: 'youtube' }), title: q, sub: 'Plays on YouTube', open: () => go('youtube', q) }))) : h('p', { class: 'note' }, 'Pick some styles, or play a few songs, to get mixes here.'));
  }
  page.append(styles, fresh, tube); return page;
}

/* ---------- YouTube, in its own player ---------- */
export async function youtubeView(q, pause) {
  const { videos } = await get(`/api/youtube?${new URLSearchParams({ q })}`), screen = h('div', { class: 'screen', hidden: true });
  const rows = videos.map((v, i) => h('button', { type: 'button', class: 'video', onclick: () => {
    pause(); const rest = [...videos.slice(i + 1), ...videos.slice(0, i)].map(x => x.id).join(',');
    const src = `https://www.youtube-nocookie.com/embed/${v.id}?${new URLSearchParams({ autoplay: 1, playsinline: 1, rel: 0, ...(rest && { playlist: rest }) })}`;
    screen.hidden = false; screen.replaceChildren(h('iframe', { src, title: 'YouTube player', allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen', allowfullscreen: true, referrerpolicy: 'strict-origin-when-cross-origin' }));
    screen.scrollIntoView({ block: 'nearest' });
  } }, h('img', { src: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`, alt: '', loading: 'lazy' }), h('span', { class: 'names' }, h('b', {}, v.title), h('span', {}, v.channel))));
  return h('div', { class: 'tube' }, h('div', { class: 'head' }, iconButton('back', 'Back', () => history.back()), h('div', {}, h('h1', {}, q), h('p', {}, `${plural(videos.length, 'video')} from YouTube, played one after another`))), screen,
    videos.length ? rows : h('p', { class: 'empty' }, 'YouTube has nothing for that. Try other words.'));
}
