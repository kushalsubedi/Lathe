// Checks the byte-range answers sw.js gives for downloaded songs: node app/sw_test.mjs app/sw.js
import { readFileSync } from 'node:fs';
const src = readFileSync(process.argv[2], 'utf8') + '\nglobalThis.ranged = ranged;';
globalThis.addEventListener = () => {}; new Function(src)();
const hit = new Response(new Blob([new Uint8Array(1000)]), { headers: { 'Content-Type': 'audio/flac' } });
const ask = async r => { const x = await ranged(hit.clone(), r); return [x.status, x.headers.get('Content-Range'), x.status === 416 ? 0 : (await x.arrayBuffer()).byteLength]; };
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`); };
eq(await ask(null), [200, null, 1000]);
eq(await ask('bytes=0-'), [206, 'bytes 0-999/1000', 1000]);
eq(await ask('bytes=100-199'), [206, 'bytes 100-199/1000', 100]);
eq(await ask('bytes=900-5000'), [206, 'bytes 900-999/1000', 100]);
eq(await ask('bytes=-10'), [206, 'bytes 990-999/1000', 10]);
eq(await ask('bytes=1000-'), [416, 'bytes */1000', 0]);
console.log('ranged ok');
