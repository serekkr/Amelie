// An edit made close to a sync must still travel (16/12/2026). Three ways it did not:
//   - saved within 3 s of the note's last sync: skipped, and the skip recorded it as synced;
//   - written on the server by the phone WHILE a pass here was uploading: recorded as seen;
//   - saved here while a pass was running: the timer then believed nothing had moved.
//
//   run: npm test
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-recent-'));
process.env.HOME = path.join(ROOT, 'home');   // the engine keeps its baselines under the home
fs.mkdirSync(path.join(process.env.HOME, '.local/share/amelie'), { recursive: true });
let bad = 0, n = 0;
const check = (name, pass, detail = '') => { n++; if (!pass) bad++; console.log(`${pass ? 'ok  ' : 'FAIL'}  ${name}${pass ? '' : '  — ' + detail}`); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function fakeServer({ latencyMs = 5 } = {}) {
  const files = new Map();                 // '/amelie/sync/notes/a.md' → { body, mtime }
  const dirs = new Set(['/amelie/sync']);
  const stats = { propfind: 0, mkcol: 0, put: 0, get: 0, del: 0, exists: 0, maxPar: 0, cur: 0 };
  const trip = async (fn) => {
    stats.cur++; if (stats.cur > stats.maxPar) stats.maxPar = stats.cur;
    try { await sleep(latencyMs); return fn(); } finally { stats.cur--; }
  };
  const client = {
    async getDirectoryContents(base, opts) {
      return trip(() => {
        stats.propfind++;
        if (!dirs.has(base.replace(/\/+$/, ''))) { const e = new Error('404 Not Found'); throw e; }
        const out = [];
        for (const [p, v] of files) if (p.startsWith(base.replace(/\/+$/, '') + '/'))
          out.push({ type: 'file', filename: p, lastmod: new Date(v.mtime).toUTCString() });
        return out;
      });
    },
    async createDirectory(d, _o) { return trip(() => { stats.mkcol++; let acc = ''; for (const seg of d.split('/')) { if (!seg) continue; acc += '/' + seg; dirs.add(acc); } }); },
    async putFileContents(p, body, _o) { return trip(() => { stats.put++; const dir = p.slice(0, p.lastIndexOf('/')); if (!dirs.has(dir)) throw new Error('409 Conflict: ' + dir); files.set(p, { body: Buffer.from(body), mtime: Date.now() }); return true; }); },
    async getFileContents(p, _o) { return trip(() => { stats.get++; const v = files.get(p); if (!v) throw new Error('404 Not Found'); return v.body; }); },
    async deleteFile(p) { return trip(() => { stats.del++; if (!files.delete(p)) throw new Error('404 Not Found'); }); },
    async exists(p) { return trip(() => { stats.exists++; return files.has(p) || dirs.has(p); }); },
    async stat(p) { return trip(() => { const v = files.get(p); if (!v) throw new Error('404 Not Found'); return { size: v.body.length, lastmod: new Date(v.mtime).toUTCString() }; }); },
  };
  return { client, files, dirs, stats };
}

// Hand the engine our client instead of the real one, through the module cache it
// reads at call time.
const wdPath = require.resolve('webdav');
let CURRENT = null;
require.cache[wdPath] = { id: wdPath, filename: wdPath, loaded: true, children: [], paths: [], exports: { createClient: () => CURRENT.client } };

const { SyncManager } = require(process.env.AMELIE_SYNC_MANAGER || path.join(HERE, '../src/sync/syncManager.js'));
const NOTES = path.join(ROOT, 'vault/notes'), ATT = path.join(ROOT, 'vault/attachments'), CONF = path.join(ROOT, 'conf/settings.json');
for (const d of [NOTES, ATT, path.dirname(CONF)]) fs.mkdirSync(d, { recursive: true });
const WD = { url: 'https://nc.example.test/remote.php/dav/files/x', remotePath: 'amelie/sync', username: 'u', password: 'p' };
const m = new SyncManager(NOTES, ATT, CONF);
m.config = { sync: { enabled: true, twoway: { enabled: true, transport: 'webdav', propagateDeletes: true, conflictCopies: true, webdav: { ...WD } } } };
for (const k of ['_startAutoSync', '_stopAutoSync', '_stopTimers', '_setupWebDAV', '_setStatus', '_progress']) m[k] = () => {};
m._decSecret = v => v; m._holdMassDelete = async () => []; m._vaultHeaderPath = () => path.join(ROOT, 'conf/.amelie-vault.json');
const pass = () => m._twowayWebdav({ ...WD });
const R = rel => '/amelie/sync/notes/' + rel;
const write = (rel, txt, at) => { const f = path.join(NOTES, rel); fs.writeFileSync(f, txt); if (at) fs.utimesSync(f, at / 1000, at / 1000); };
const here = rel => fs.readFileSync(path.join(NOTES, rel), 'utf8');
const there = rel => CURRENT.files.get(R(rel))?.body.toString();
const mtime = rel => fs.statSync(path.join(NOTES, rel)).mtimeMs;
const copies = () => fs.readdirSync(NOTES).filter(f => f.includes('conflitto'));

try {
  CURRENT = fakeServer();
  write('a.md', 'one'); write('b.md', 'one'); write('c.md', 'one');
  await pass();
  write('a.md', 'two', mtime('a.md') + 900);
  await pass();
  check('saved 0.9 s after its last sync: it goes up', there('a.md') === 'two', there('a.md'));

  CURRENT.files.set(R('b.md'), { body: Buffer.from('from the phone'), mtime: CURRENT.files.get(R('b.md')).mtime + 2000 });
  await pass();
  check('changed on the server 2 s after its last sync: it comes down', here('b.md') === 'from the phone', here('b.md'));
  let r = await pass();
  check('and then everything is settled', !r.uploaded && !r.downloaded && !r.conflicts, JSON.stringify(r));
  write('b.md', 'edited after download', mtime('b.md') + 900);
  await pass();
  check('edited just after coming down: it goes up, no conflict copy', there('b.md') === 'edited after download' && !copies().length, there('b.md') + ' ' + copies());

  // The phone writes c.md while this PC is uploading a.md.
  const put = CURRENT.client.putFileContents;
  CURRENT.client.putFileContents = async (...x) => {
    const out = await put(...x);
    CURRENT.files.set(R('c.md'), { body: Buffer.from('phone, meanwhile'), mtime: Date.now() + 60000 });
    CURRENT.client.putFileContents = put;
    return out;
  };
  write('a.md', 'three', Date.now() + 5000);
  await pass();
  await pass();
  check('written by the phone during our pass: it comes down at the next one', here('c.md') === 'phone, meanwhile', here('c.md'));

  // Clock skew: a server 2 s ahead must not make our own upload look edited.
  CURRENT = fakeServer(); fs.writeFileSync(path.join(process.env.HOME, '.local/share/amelie/twoway-state.json'), '{}');
  const put2 = CURRENT.client.putFileContents;
  CURRENT.client.putFileContents = async (p, b, o) => { const out = await put2(p, b, o); CURRENT.files.get(p).mtime += 2000; return out; };
  await pass();
  r = await pass();
  check('a server clock 2 s ahead: nothing bounces back', !r.uploaded && !r.downloaded && !r.conflicts, JSON.stringify(r));

  // The timer: a note saved while the pass runs.
  m._busy = () => false; m._twowayRemoteSignature = async () => 'same';
  let runs = 0;
  m.runTwoway = async () => { runs++; if (runs === 1) write('a.md', 'saved during the pass', Date.now() + 9000); return { success: true }; };
  m._twLocalSig = undefined;
  await m._twowayTick(); await m._twowayTick();
  check('saved while a pass was running: the timer runs another', runs === 2, 'runs=' + runs);
  await m._twowayTick(); await m._twowayTick();
  check('and then it stops', runs === 2, 'runs=' + runs);
} catch (e) { check('got to the end', false, e.stack); }
fs.rmSync(ROOT, { recursive: true, force: true });
console.log(`\n${n - bad}/${n}`);
process.exit(bad ? 1 : 0);
