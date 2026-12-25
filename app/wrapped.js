// Wrapped: your own listening, told in a few full-screen cards and one picture to share.
import { h, iconButton, get, plural, cover, loadCover, toast } from './ui.js';

const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const nice = (day, o = { day: 'numeric', month: 'long' }) => new Date(day + 'T12:00').toLocaleDateString(undefined, o);
const clock = n => new Date(2024, 0, 1, n).toLocaleTimeString(undefined, { hour: 'numeric' });
const amount = s => s < 5400 ? plural(Math.max(1, Math.round(s / 60)), 'minute') : `${(s / 3600).toLocaleString(undefined, { maximumFractionDigits: s < 36000 ? 1 : 0 })} hours`;
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, a, ...kids) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); e.append(...kids); return e; };

function periods(years) {
  const t = new Date(), y = t.getFullYear(), list = [
    { name: String(y), from: `${y}-01-01`, to: iso(t) },
    { name: t.toLocaleDateString(undefined, { month: 'long' }), from: iso(new Date(y, t.getMonth(), 1)), to: iso(t) },
    { name: 'All time', from: '2000-01-01', to: iso(t) }];
  for (const p of years) if (+p !== y) list.push({ name: p, from: `${p}-01-01`, to: `${p}-12-31` });
  return list;
}

// Hours of the day around a dial, midnight at the top.
function dial(hours) {
  const top = Math.max(...hours, 1), peak = hours.indexOf(Math.max(...hours)), g = svg('svg', { viewBox: '-97 -97 194 194', class: 'dial', role: 'img', 'aria-label': `Listening by hour. Busiest around ${clock(peak)}.` });
  hours.forEach((v, i) => {
    const a = (i + .5) / 24 * 2 * Math.PI, x = Math.sin(a), y = -Math.cos(a), len = 42 + (v ? 6 + 44 * v / top : 1);
    g.append(svg('line', { x1: x * 40, y1: y * 40, x2: x * len, y2: y * len, class: i === peak ? 'peak' : v ? 'some' : 'none' }));
  });
  for (const [n, x, y] of [[0, 0, -24], [6, 23, 3], [12, 0, 30], [18, -23, 3]]) { const t = svg('text', { x, y, 'text-anchor': 'middle' }); t.textContent = clock(n).replace(/:00/, ''); g.append(t); }
  return g;
}

function slides(d, p) {
  const s = d.topSongs[0], a = d.topArtists[0], out = [], peak = d.hours.indexOf(Math.max(...d.hours));
  const span = p.name === 'All time' ? 'since you started' : `in ${p.name}`;
  const rank = (list, text) => h('ol', {}, list.map((x, i) => h('li', { style: { '--share': x.v / list[0].v } }, cover(x.c, 200), h('span', { class: 'names' }, h('b', {}, x.n), h('span', {}, text(x))), h('span', { class: 'num' }, i + 1))));
  out.push({ hue: 265, hue2: 75, el: [h('p', { class: 'lead' }, `You listened for`), h('p', { class: 'giant' }, amount(d.seconds)), h('p', { class: 'lead' }, `${span}, across ${plural(d.plays, 'play')} of ${plural(d.songs, 'song')}.`), d.newSongs > 0 && h('p', { class: 'note' }, `${plural(d.newSongs, 'song')} you heard here for the first time.`)] });
  out.push({ hue: 20, hue2: 95, el: [h('p', { class: 'lead' }, 'The song you kept coming back to'), h('div', { class: 'hero' }, cover(s, 600)), h('p', { class: 'title' }, s.title), h('p', { class: 'lead' }, `${s.artist ? s.artist + ', ' : ''}played ${plural(s.plays, 'time')}`)] });
  if (d.topSongs.length > 2) out.push({ hue: 165, hue2: 60, el: [h('h2', {}, 'Your top songs'), rank(d.topSongs.map(x => ({ c: x, n: x.title, a: x.artist, v: x.plays })), x => `${x.a ? x.a + ', ' : ''}${plural(x.v, 'play')}`)] });
  if (a) out.push({ hue: 330, hue2: 70, el: d.topArtists.length > 1 ? [h('p', { class: 'lead' }, 'Nobody got more of your time than'), h('p', { class: 'giant name' }, a.name), rank(d.topArtists.map(x => ({ c: x, n: x.name, v: x.seconds })), x => amount(x.v))] : [h('p', { class: 'lead' }, 'Nobody got more of your time than'), h('div', { class: 'hero' }, cover(a, 600)), h('p', { class: 'giant name' }, a.name), h('p', { class: 'lead' }, amount(a.seconds))] });
  out.push({ hue: 235, hue2: 50, el: [h('p', { class: 'lead' }, 'Your hour is'), h('p', { class: 'giant' }, clock(peak)), dial(d.hours), h('p', { class: 'lead' }, ['Music for when everyone else is asleep.', 'You start the day with music.', 'Music carries you through the afternoon.', 'Evenings are for listening.'][peak < 5 ? 0 : peak < 12 ? 1 : peak < 17 ? 2 : 3])] });
  out.push({ hue: 45, hue2: 200, el: d.streak.length > 1
    ? [h('p', { class: 'lead' }, 'Your longest streak'), h('p', { class: 'giant' }, plural(d.streak.length, 'day')), h('p', { class: 'lead' }, `in a row, ${nice(d.streak.start)} to ${nice(d.streak.end)}.`), h('p', { class: 'note' }, `Your biggest day was ${nice(d.bestDay.day)}, with ${amount(d.bestDay.seconds)}.`)]
    : [h('p', { class: 'lead' }, 'Your biggest day'), h('p', { class: 'giant' }, nice(d.bestDay.day)), h('p', { class: 'lead' }, `${amount(d.bestDay.seconds)} across ${plural(d.bestDay.plays, 'play')}.`)] });
  const c = h('canvas', { width: 1080, height: 1920, role: 'img', 'aria-label': 'A picture that sums up your listening' }), save = h('button', { type: 'button', class: 'big' }, 'Share picture');
  const ready = poster(c, d, p); save.onclick = () => share(c, ready, p);
  out.push({ hue: 265, hue2: 75, last: true, el: [c, save] });
  return out;
}

async function share(c, ready, p) {
  await ready; const blob = await new Promise(r => c.toBlob(r, 'image/png')), file = new File([blob], `Lathe ${p.name}.png`, { type: 'image/png' });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { return await navigator.share({ files: [file] }); } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = h('a', { href: URL.createObjectURL(blob), download: file.name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); toast('Picture saved to your downloads.');
}

async function poster(c, d, p) {
  const g = c.getContext('2d'), ink = '#f6f3ff', gold = 'oklch(.85 .15 75)', F = (px, w = 600, st = 'normal') => { g.font = `${w} ${px}px Anek, system-ui, sans-serif`; if ('fontStretch' in g) g.fontStretch = st; };
  await Promise.all([document.fonts.load('700 80px Anek'), document.fonts.load('500 80px Anek')]).catch(() => {});
  const fit = (t, x, y, w) => { if (g.measureText(t).width > w) { while (t && g.measureText(t + '…').width > w) t = [...t].slice(0, -1).join(''); t = t.trim() + '…'; } g.fillText(t, x, y); };
  g.fillStyle = 'oklch(.4 .14 265)'; g.fillRect(0, 0, 1080, 1920);
  const { img } = await loadCover(d.topSongs[0]), cx = 540, cy = 560, R = 285;
  g.save(); g.beginPath(); g.arc(cx, cy, R, 0, 7); g.clip(); if (img) g.drawImage(img, cx - R, cy - R, R * 2, R * 2); g.restore();
  const top = Math.max(...d.hours, 1); g.lineCap = 'round'; g.lineWidth = 16;
  for (let i = 0; i < 96; i++) {
    const a = (i + .5) / 96 * 2 * Math.PI, v = d.hours[Math.floor(i / 4)] / top, len = 6 + 105 * v, x = Math.sin(a), y = -Math.cos(a);
    g.strokeStyle = v ? gold : 'rgba(255,255,255,.28)'; g.beginPath(); g.moveTo(cx + x * (R + 24), cy + y * (R + 24)); g.lineTo(cx + x * (R + 24 + len), cy + y * (R + 24 + len)); g.stroke();
  }
  g.fillStyle = ink; F(64, 700, 'condensed'); g.fillText(p.name === 'All time' ? 'All my listening' : `My ${p.name} in music`, 80, 130);
  F(170, 700, 'condensed'); fit(amount(d.seconds), 80, 1180, 920);
  const col = (title, list, x) => { g.fillStyle = gold; F(40, 600); g.fillText(title, x, 1300); g.fillStyle = ink; F(44, 500, 'semi-condensed'); list.forEach((t, i) => fit(t, x, 1375 + i * 72, 440)); };
  col('Top songs', d.topSongs.map(s => s.title), 80); col('Top artists', d.topArtists.map(a => a.name), 560);
  F(36, 500); g.fillStyle = 'rgba(255,255,255,.8)'; g.fillText('Played on my own server, with Lathe', 80, 1830);
}

export async function openWrapped(root, { close }) {
  root.hidden = false; root.style.cssText = '--h:265;--h2:75;--k:1'; let deck = [], at = 0, choice = null, list = null;
  const bars = h('div', { class: 'bars', 'aria-hidden': 'true' }), stage = h('div', { class: 'card', 'aria-live': 'polite' }), pick = h('div', { class: 'periods', role: 'group', 'aria-label': 'Period' }), x = iconButton('close', 'Close Wrapped', close);
  const back = iconButton('back', 'Previous card', () => to(at - 1)), fwd = iconButton('back', 'Next card', () => to(at + 1), 'flip'), foot = h('div', { class: 'foot' }, back, pick, fwd);
  root.replaceChildren(bars, x, stage, foot); x.focus();
  const to = i => {
    if (i < 0 || i >= deck.length) return; at = i; const s = deck[i]; root.style.setProperty('--h', s.hue); root.style.setProperty('--h2', s.hue2);
    stage.className = 'card' + (s.last ? ' poster' : ''); stage.replaceChildren(...s.el.filter(Boolean)); stage.scrollTop = 0;
    bars.replaceChildren(...deck.map((_, n) => h('i', { class: n <= i ? 'on' : '' }))); back.disabled = i === 0; fwd.disabled = i === deck.length - 1;
  };
  const load = async p => {
    choice = p; draw();
    try {
      const d = await get(`/api/wrapped?${new URLSearchParams({ from: p.from, to: p.to })}`); if (choice !== p || root.hidden) return;
      if (!list || list.length === 3) { const l = periods(d.years); if (l.length > 3) { list = l; choice = p = list.find(q => q.name === p.name); draw(); } }
      if (!d.plays) { deck = []; bars.replaceChildren(); back.disabled = fwd.disabled = true; stage.className = 'card'; stage.replaceChildren(h('p', { class: 'title' }, 'No plays to show yet'), h('p', { class: 'lead' }, 'A song counts once you have heard 30 seconds of it, or half of a shorter one. Play a few songs here and come back.')); return; }
      deck = slides(d, p); to(0);
    } catch (e) { stage.replaceChildren(h('p', { class: 'title' }, "Couldn't load your listening"), h('p', { class: 'lead' }, e.message)); }
  };
  const draw = () => pick.replaceChildren(...list.map(p => h('button', { type: 'button', class: 'txt', 'aria-pressed': p === choice, onclick: () => load(p) }, p.name)));
  list = periods([]);
  const keys = e => {
    if (root.hidden) return document.removeEventListener('keydown', keys);
    if (e.key === 'Escape') { e.stopPropagation(); close(); } if (e.key === 'ArrowRight') to(at + 1); if (e.key === 'ArrowLeft') to(at - 1);
    if (e.key === 'Tab') { const f = [...root.querySelectorAll('button:not(:disabled)')], i = f.indexOf(document.activeElement); if (e.shiftKey ? i <= 0 : i === f.length - 1) { e.preventDefault(); f.at(e.shiftKey ? -1 : 0).focus(); } }
  };
  document.addEventListener('keydown', keys);
  stage.onclick = e => { if (e.target.closest('button,canvas') || !deck.length || getSelection().toString()) return; const r = stage.getBoundingClientRect(); to(at + (e.clientX < r.left + r.width * .3 ? -1 : 1)); };
  let sx = null; stage.onpointerdown = e => { sx = e.clientX; }; stage.onpointerup = e => { if (sx != null && Math.abs(e.clientX - sx) > 50 && e.pointerType !== 'mouse') { to(at + (e.clientX < sx ? 1 : -1)); stage.addEventListener('click', q => q.stopImmediatePropagation(), { once: true, capture: true }); } sx = null; };
  await load(list[0]);
}
