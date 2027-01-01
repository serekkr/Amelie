// A WebDAV server that sends Amelie somewhere else must not receive the notes or the
// password, and the notes must still be here once the real server is back.
//
// Before (reproduced on Windows, 01/01/2027): the redirect was followed, the note was
// uploaded to the other server and recorded as synced; on the next pass the real server
// did not have it, and it was removed from this computer.
//
//   run: npm test
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-wdredir-'));
process.env.HOME = path.join(ROOT, 'home');              // the sync baseline lives under the home
process.env.LOCALAPPDATA = path.join(ROOT, 'home');
process.env.USERPROFILE = path.join(ROOT, 'home');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { SyncManager } = require(path.join(process.env.AMELIE_SRC || path.join(HERE, '../src'), 'sync/syncManager.js'));

let bad = 0, n = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  — ' + JSON.stringify(detail)}`); };

function server() {
  const files = new Map(), dirs = new Set(['/', '/dav', '/dav/amelie', '/dav/amelie/sync']), seen = [], st = { answer: null };
  const srv = http.createServer((q, s) => { const c = []; q.on('data', (x) => c.push(x)); q.on('end', () => {
    const body = Buffer.concat(c); seen.push({ m: q.method, auth: !!q.headers.authorization, body: body.toString() });
    const go = (k, b = '', h = {}) => { s.writeHead(k, { 'content-length': Buffer.byteLength(b), ...h }); s.end(b); };
    if (st.answer && st.answer(q, go)) return;
    const p = decodeURIComponent(q.url).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
    const one = (x, f) => `<d:response><d:href>${encodeURI(x)}</d:href><d:propstat><d:prop><d:getlastmodified>${new Date(f ? f.m : 0).toUTCString()}</d:getlastmodified><d:resourcetype>${f ? '' : '<d:collection/>'}</d:resourcetype>${f ? `<d:getcontentlength>${f.b.length}</d:getcontentlength>` : ''}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
    if (q.method === 'PROPFIND') { if (!dirs.has(p) && !files.has(p)) return go(404); const sub = (x) => q.headers.depth !== '0' && x.startsWith(p + '/');
      return go(207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${one(p, files.get(p))}${[...dirs].filter(sub).map((x) => one(x)).join('')}${[...files].filter(([x]) => sub(x)).map(([x, f]) => one(x, f)).join('')}</d:multistatus>`, { 'content-type': 'application/xml' }); }
    if (q.method === 'MKCOL') { if (dirs.has(p)) return go(405); dirs.add(p); return go(201); }
    if (q.method === 'PUT') { files.set(p, { b: body, m: Date.now() }); return go(201); }
    if (q.method === 'GET') return files.has(p) ? go(200, files.get(p).b) : go(404);
    if (q.method === 'DELETE') return go(files.delete(p) ? 204 : 404);
    go(200);
  }); });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, files, seen, st, port: srv.address().port })));
}

const NOTES = path.join(ROOT, 'vault', 'notes'), ATT = path.join(ROOT, 'vault', 'attachments'), CONF = path.join(ROOT, 'conf', 'settings.json');
// Without this folder the baseline is never written, and nothing could ever be deleted.
const STATE = [path.join(process.env.HOME, '.local', 'share', 'amelie'), path.join(process.env.HOME, 'Amelie')];
for (const d of [NOTES, ATT, path.dirname(CONF), ...STATE]) fs.mkdirSync(d, { recursive: true });
const real = await server(), other = await server();
const WD = { url: `http://127.0.0.1:${real.port}/dav`, remotePath: 'amelie/sync', username: 'u', password: 'PAROLA' };
function mgr(wd = WD) {
  const m = new SyncManager(NOTES, ATT, CONF);
  m.config = { sync: { enabled: true, twoway: { enabled: true, transport: 'webdav', propagateDeletes: true, conflictCopies: true, webdav: wd } } };
  m._setStatus = () => {}; m._progress = () => {}; m._holdMassDelete = async () => []; m._vaultHeaderPath = () => path.join(ROOT, 'conf', '.none');
  return m;
}
const pass = (wd) => mgr(wd)._twowayWebdav({ ...(wd || WD) }).then((r) => ({ r }), (e) => ({ err: e.message }));
const write = (f, t) => fs.writeFileSync(path.join(NOTES, f), t), here = (f) => fs.existsSync(path.join(NOTES, f)), there = (f) => [...real.files.keys()].some((k) => k.endsWith('/notes/' + f));
const log = console.log; for (const k of ['warn', 'error']) console[k] = () => {};

for (let i = 0; i < 5; i++) write(`nota ${i}.md`, `SEGRETO ${i}`);
let r = await pass(); check('an ordinary pass works', !r.err && there('nota 4.md'), r);
check('the pass is remembered', STATE.some((d) => fs.existsSync(path.join(d, 'twoway-state.json'))));

for (const [what, host, code] of [['another port', '127.0.0.1', 302], ['another port', '127.0.0.1', 307], ['another host', 'localhost', 307]]) {
  const f = `nuova ${host} ${code}.md`; write(f, 'SEGRETO nuovo'); other.seen.length = 0;
  real.st.answer = (q, go) => { go(code, '', { location: `http://${host}:${other.port}${q.url}` }); return true; };
  r = await pass(); real.st.answer = null;
  check(`${code} to ${what}: nothing reaches the other server`, !other.seen.length, other.seen.map((x) => [x.m, x.auth]).slice(0, 4));
  check(`${code} to ${what}: the pass fails and says why`, /rimanda a un altro indirizzo/.test(r.err || ''), r);
  r = await pass(); check(`${code} to ${what}: back on the real server, the new note is kept and sent`, here(f) && there(f), { r, here: here(f), there: there(f) });
}

// a login page that answers 200 to everything, without redirecting
write('in hotel.md', 'SEGRETO hotel'); real.st.answer = (q, go) => { go(200, '<html><body>Login</body></html>', { 'content-type': 'text/html' }); return true; };
r = await pass(); real.st.answer = null; check('a login page in place of the server: the pass fails', !!r.err, r);
r = await pass(); check('after the login page every note is here and there', ['in hotel.md', 'nota 0.md', 'nota 4.md'].every((f) => here(f) && there(f)) && fs.readFileSync(path.join(NOTES, 'nota 0.md'), 'utf8') === 'SEGRETO 0', r);

// a redirect inside the same server is ordinary (a missing final slash) and still followed
write('barra.md', 'x'); real.st.answer = (q, go) => { if (q.method !== 'PROPFIND' || q.url.endsWith('/')) return false; go(301, '', { location: q.url + '/' }); return true; };
r = await pass(); real.st.answer = null; check('a redirect inside the same server is followed', !r.err && there('barra.md'), r);

// a saved password that cannot be read any more
real.seen.length = 0; r = await pass({ ...WD, password: { __enc: Buffer.alloc(60, 1).toString('base64') } });
check('unreadable password: its own message', /Password salvata non leggibile/.test(r.err || ''), r);
check('unreadable password: no login attempt', !real.seen.length, real.seen.length);

real.srv.close(); other.srv.close(); fs.rmSync(ROOT, { recursive: true, force: true });
log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
