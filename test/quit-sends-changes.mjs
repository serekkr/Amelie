// The real app, closed for real: what was written before closing must be on the server
// when the process is gone; reopening during the closing sync must give a new window.
// Fake HOME, a tiny WebDAV server on localhost, no tunnel (AMELIE_TEST=1).
//
//   run: npm run test:quitsync      (needs xvfb-run)
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = path.join(REPO, 'node_modules/electron/dist/electron');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, pass, detail = '') => results.push({ name, pass: !!pass, detail });
const until = async (f, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await sleep(100); } return false; };

const files = new Map(), dirs = new Set(['/', '/amelie', '/amelie/sync']);
let putDelay = 0, puts = [], requests = 0;
const srv = http.createServer((q, s) => {
  requests++;
  const p = decodeURIComponent(new URL(q.url, 'http://x').pathname).replace(/\/+$/, '') || '/';
  const chunks = []; q.on('data', c => chunks.push(c)); q.on('end', async () => {
    const end = (c, b = '', h = {}) => { s.writeHead(c, h); s.end(b); };
    if (q.method === 'PROPFIND') {
      if (!dirs.has(p) && !files.has(p)) return end(404);
      const one = (k) => { const f = files.get(k);
        return `<d:response><d:href>${encodeURI(k)}</d:href><d:propstat><d:prop><d:getlastmodified>${new Date(f ? f.t : 0).toUTCString()}</d:getlastmodified>` +
          `<d:getetag>"${f ? f.t : k.length + files.size}"</d:getetag><d:resourcetype>${f ? '' : '<d:collection/>'}</d:resourcetype>${f ? `<d:getcontentlength>${f.b.length}</d:getcontentlength>` : ''}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`; };
      const keys = q.headers.depth === '0' ? [p] : [p, ...[...dirs, ...files.keys()].filter(k => k !== p && k.startsWith(p + '/'))];
      return end(207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${keys.map(one).join('')}</d:multistatus>`, { 'Content-Type': 'application/xml' });
    }
    if (q.method === 'MKCOL') { if (dirs.has(p)) return end(405); dirs.add(p); return end(201); }
    if (q.method === 'PUT') { if (putDelay) await sleep(putDelay); puts.push(p); files.set(p, { b: Buffer.concat(chunks), t: Date.now() }); return end(201); }
    if (q.method === 'GET') return files.has(p) ? end(200, files.get(p).b) : end(404);
    if (q.method === 'DELETE') { files.delete(p); return end(204); }
    end(405);
  });
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}`;

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-quit-'));
const NOTES = path.join(HOME, 'vault/notes'), APP = path.join(HOME, '.local/share/amelie');
fs.mkdirSync(NOTES, { recursive: true }); fs.mkdirSync(APP, { recursive: true });
fs.writeFileSync(path.join(NOTES, 'a.md'), '# a\n');
fs.writeFileSync(path.join(APP, 'amelie.json'), JSON.stringify({ vaultPath: path.join(HOME, 'vault'), encryption: { enabled: false } }));
fs.writeFileSync(path.join(APP, 'settings.json'), JSON.stringify({ sync: { enabled: true, twoway: { enabled: true, transport: 'webdav', intervalMinutes: 600,
  webdav: { url, username: 'u', password: 'p', remotePath: 'amelie/sync' } } } }));
// One X server for every launch, so a second instance finds the first.
const XD = ':' + (200 + process.pid % 700);
const x = spawn('Xvfb', [XD, '-screen', '0', '1280x800x24'], { stdio: 'ignore' });
const env = { ...process.env, HOME, XDG_CONFIG_HOME: path.join(HOME, '.config'), DISPLAY: XD, WAYLAND_DISPLAY: '', AMELIE_TEST: '1', AMELIE_TEST_QUITSYNC: '1' };
const PORT = 9400 + process.pid % 90;
let log = '';
const start = () => { const c = spawn(ELECTRON, [REPO, '--ozone-platform=x11', `--remote-debugging-port=${PORT}`], { env, detached: true });
  c.stdout.on('data', d => log += d); c.stderr.on('data', d => log += d); return c; };
const page = async () => { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(t => t.type === 'page' && /index\.html/.test(t.url)); } catch { return null; } };
const evalIn = async (expression) => { const ws = new WebSocket((await page()).webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  const out = new Promise(r => { ws.onmessage = r; ws.onclose = r; });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })); const m = await out; try { ws.close(); } catch {} return m.data && JSON.parse(m.data).result?.result?.value; };
const ready = () => until(async () => (await page()) && (await evalIn('document.readyState==="complete" && !!window.inkwell && !document.documentElement.hasAttribute("data-booting")')), 20000);
const close = () => evalIn('setTimeout(()=>window.close(),50);1');
const gone = (c, ms) => until(() => c.exitCode !== null || c.signalCode !== null, ms);
const has = (n) => files.has('/amelie/sync/notes/' + n);
let c;
setTimeout(() => { console.error('TIMEOUT\n' + log.slice(-2000)); cleanup(); process.exit(2); }, 75000).unref();
function cleanup() {
  try { process.kill(-c.pid, 'SIGKILL'); } catch {}
  // a relaunched app is not our child: find it by its throw-away HOME
  for (const pid of fs.readdirSync('/proc').filter(d => /^\d+$/.test(d))) { try { if (fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes('HOME=' + HOME)) process.kill(+pid, 'SIGKILL'); } catch {} }
  try { x.kill(); } catch {} srv.close(); spawnSync('sleep', ['0.3']); fs.rmSync(HOME, { recursive: true, force: true });
}
try {
  await sleep(500);
  c = start(); check('the app starts', await ready());
  fs.writeFileSync(path.join(NOTES, 'nuovo.md'), 'scritto prima di chiudere\n');
  const before = has('nuovo.md');
  await close();
  check('it exits by itself after closing', await gone(c, 15000));
  check('the new note was NOT up before closing, and IS after', !before && has('nuovo.md'), `before=${before} puts=${puts}`);

  c = start(); await ready();
  fs.writeFileSync(path.join(NOTES, 'lento.md'), 'x\n'); putDelay = 8000;
  await close();
  check('it is still sending when reopened', await until(() => /Closing: sending[^]*Closing: sending/.test(log), 8000) && c.exitCode === null);
  await until(async () => !(await page()), 3000);
  const t = Date.now(); const second = start();
  check('reopening while it sends gives a new window', (await gone(c, 7000)) && await ready(), `after ${Date.now() - t} ms`);
  await gone(second, 3000);
} catch (e) { check('no exception', false, e.stack); }
cleanup();
let bad = 0; for (const r of results) { console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : '  ' + r.detail}`); if (!r.pass) bad++; }
if (bad) console.log(log.slice(-2500));
process.exit(bad ? 1 : 0);
