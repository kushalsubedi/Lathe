// Checks that unique() keeps one copy of each song: node app/unique_test.mjs
globalThis.document = { querySelector: () => null };
const { tidy, unique } = await import('./ui.js');
const song = (id, title, artist, duration, extra = {}) => tidy({ id, title, artist, duration, size: 100, created: '2026-01-01', ...extra });
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`); };
const ids = s => unique(s).map(x => x.id);
eq(ids([song('a', 'Yellow', 'Coldplay', 266), song('b', 'Yellow', 'Coldplay', 266)]), ['a']);                       // exact copies
eq(ids([song('a', 'Mero Prem', 'Axix', 222), song('b', 'Mero Prem', 'AXIX', 223)]), ['a']);                           // case, a second apart
eq(ids([song('a', 'Song', 'X', 200), song('b', 'Song', 'X', 200, { starred: '2026' })]), ['b']);                      // the hearted copy wins
eq(ids([song('a', 'Song', 'X', 200), song('b', 'Song', 'X', 200, { size: 900 })]), ['b']);                            // then the bigger file
eq(ids([song('a', 'Song', 'X', 200), song('b', 'Song', 'X', 260)]), ['a', 'b']);                                      // a live version stays
eq(ids([song('a', 'Song', 'X', 200), song('b', 'Song', 'Y', 200)]), ['a', 'b']);                                      // other artist stays
eq(ids([song('a', 'Track 1', '', 200), song('b', 'Track 1 (1)', '', 200)]), ['a']);                                   // browser "(1)" copy
console.log('unique ok');
if (process.argv[2]) { // optional: a saved search3 answer, to see what a real library loses
  const all = JSON.parse((await import('node:fs')).readFileSync(process.argv[2], 'utf8'))['subsonic-response'].searchResult3.song.map(tidy);
  console.log(`${all.length} songs, ${unique(all).length} after removing copies`);
}
