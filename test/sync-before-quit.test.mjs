// The closing sync (27/12/2026): a PDF added at 12:03 reached the server at 14:33, when
// Amelie was next opened, because the two-way timer dies with the app. On close there is
// now ONE pass, and only if the vault changed since the last good one — not an upload per
// edit, which serekkr refused (too many writes on the server).
//
// Real SyncManager.syncBeforeQuit/runTwoway; the pass itself (_syncTwoway) is a stub.
//
//   run: npm test
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-quitsync-'));
process.env.HOME = path.join(ROOT, 'home');
fs.mkdirSync(path.join(process.env.HOME, '.local', 'share', 'amelie'), { recursive: true });
const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { SyncManager } = require(path.join(HERE, '../src/sync/syncManager.js'));

const results = [];
const check = (name, pass, detail = '') => results.push({ name, pass: !!pass, detail });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let n = 0;
function mgr({ twoway = {}, enabled = true, pass = async () => ({ uploaded: 1 }) } = {}) {
  const vault = path.join(ROOT, 'v' + (++n));
  fs.mkdirSync(path.join(vault, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(vault, 'notes', 'a.md'), 'uno');
  const m = new SyncManager(path.join(vault, 'notes'), path.join(vault, 'attachments'), path.join(ROOT, 'settings.json'));
  m.config = { sync: { enabled, twoway: { enabled: true, transport: 'webdav', intervalMinutes: 15,
    webdav: { url: 'http://127.0.0.1:1/dav', username: 'x', remotePath: 'amelie/sync' }, ...twoway } } };
  m.passes = 0; m.edit = (t = 'due e tre') => fs.writeFileSync(path.join(vault, 'notes', 'a.md'), t);
  m._setStatus = (s) => { m.status = s; };
  m._progress = () => {}; m._saveTwowayReport = () => null; m._recordTwowayState = () => {};
  m._syncTwoway = async () => { m.passes++; return pass(m); };
  return m;
}

{ const m = mgr(); await m.runTwoway(); const r = await m.syncBeforeQuit();
  check('nothing changed since the last pass → no pass', !r.ran && m.passes === 1, JSON.stringify(r)); }
{ const m = mgr(); await m.runTwoway(); m.edit(); const r = await m.syncBeforeQuit();
  check('changed → exactly one pass', r.ran && r.success && m.passes === 2, JSON.stringify(r)); }
{ const m = mgr(); const r = await m.syncBeforeQuit();
  check('no pass yet this session → one pass', r.ran && m.passes === 1, JSON.stringify(r)); }
{ const m = mgr({ pass: async (x) => { if (x.passes === 1) x.edit('scritto durante il giro'); return { uploaded: 1 }; } });
  await m.runTwoway(); await m.syncBeforeQuit();
  check('an edit made while a pass ran still goes up', m.passes === 2, `passes=${m.passes}`); }
{ const m = mgr({ pass: async (x) => { if (x.passes === 1) await sleep(100); return { uploaded: 1 }; } });
  const p = m.runTwoway(); const r = await m.syncBeforeQuit(); await p;
  check('a pass in flight that covers everything is awaited, not repeated', !r.ran && m.passes === 1, `passes=${m.passes}`); }
{ const m = mgr({ pass: () => new Promise(() => {}) }); const t = Date.now(); const r = await m.syncBeforeQuit({ maxMs: 150 });
  check('a server that never answers cannot hold the exit', r.timeout && Date.now() - t < 1500, JSON.stringify(r)); }
{ const m = mgr({ pass: async () => { throw new Error('getaddrinfo EAI_AGAIN x'); } }); const r = await m.syncBeforeQuit();
  check('no network → one try, no retry timer', r.ran && !r.success && m.passes === 1 && !m._twowayRetryTimer, JSON.stringify(r)); }
{ const m = mgr({ twoway: { enabled: false } }); await m.syncBeforeQuit(); check('sync off → no pass', m.passes === 0); }
{ const m = mgr({ enabled: false }); await m.syncBeforeQuit(); check('all sync off → no pass', m.passes === 0); }
{ const m = mgr({ twoway: { dailyTime: '18:00' } }); await m.syncBeforeQuit(); check('fixed daily time → no pass', m.passes === 0); }
{ const m = mgr(); m._plaintextOpen = true; await m.syncBeforeQuit(); check('vault open in plaintext → no pass', m.passes === 0); }

let fail = 0;
for (const r of results) { console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : '  ' + r.detail}`); if (!r.pass) fail++; }
console.log(`\n${results.length - fail}/${results.length} passed`);
fs.rmSync(ROOT, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
