// Encryption and the two-way sync between computers, with the real app twice and a small server.
//   · a second PC with notes in clear joins an encrypted vault: nothing of its own may reach the
//     server before the password is given (02/01/2027: its notes went up in clear for one pass);
//   · switching the encryption off on a synced PC stays off: the key header still on the server
//     must not switch it on again.
// run: node test/encrypted-vault-two-pcs.cdp.mjs   (APP=<unpacked binary>, PORT=)
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path'; import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), PORT = +(process.env.PORT || 9840), ROOT = `/tmp/amelie-twopcs-${PORT}`, PASS = 'password-prova';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); fs.rmSync(ROOT, { recursive: true, force: true });
const until = async (f, ms = 12000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await f(); if (v && !String(v).startsWith('ERR')) return v; await sleep(120); } return false; };
let bad = 0, n = 0; const check = (name, ok, d) => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : '  ' + JSON.stringify(d)}`); };
const files = new Map(), dirs = new Set(['/', '/amelie', '/amelie/sync']);
let putDelay = 0, puts = [], requests = 0, broken = '';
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
    if (q.method === 'PUT') { if (putDelay) await sleep(putDelay); puts.push([p, Buffer.concat(chunks)]); files.set(p, { b: Buffer.concat(chunks), t: Date.now() }); return end(201); }
    if (q.method === 'GET' && broken && p.endsWith(broken)) return end(500);
    if (q.method === 'GET') return files.has(p) ? end(200, files.get(p).b) : end(404);
    if (q.method === 'DELETE') { files.delete(p); return end(204); }
    end(405);
  });
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}`;

const D = 500 + (PORT % 200), X = spawn('Xvfb', [`:${D}`, '-screen', '0', '1280x860x24'], { stdio: 'ignore' }); await sleep(700);
const PNG = Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), Buffer.from('SEGRETO-foto')]);
const apps = [];
const pc = async (k, seed) => {
  const H = `${ROOT}/pc${k}`, V = `${H}/vault`, S = `${H}/.local/share/amelie`, port = PORT + k;
  for (const [p, d] of Object.entries(seed)) { fs.mkdirSync(path.dirname(`${V}/${p}`), { recursive: true }); fs.writeFileSync(`${V}/${p}`, d); } fs.mkdirSync(S, { recursive: true });
  fs.writeFileSync(`${S}/amelie.json`, JSON.stringify({ vaultPath: V, encryption: { enabled: false } }));
  fs.writeFileSync(`${S}/settings.json`, JSON.stringify({ sync: { enabled: true, twoway: { enabled: true, transport: 'webdav', intervalMinutes: 600, webdav: { url, username: 'u', password: 'p', remotePath: 'amelie/sync' } } } }));
  const env = { ...process.env, HOME: H, DISPLAY: `:${D}`, WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11', DBUS_SESSION_BUS_ADDRESS: 'disabled:', AMELIE_TEST: '1' }; delete env.XDG_CONFIG_HOME; delete env.ELECTRON_RUN_AS_NODE;
  const app = spawn(process.env.APP || `${REPO}/node_modules/electron/dist/electron`, [...(process.env.APP ? [] : [REPO]), `--remote-debugging-port=${port}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11'], { env, stdio: 'ignore', detached: true }); apps.push(app);
  const t = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => /index\.html/.test(x.url)); } catch {} }, 20000);
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; }); let id = 0; const w = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); w.get(m.id)?.(m); };
  const ev = async (x) => { const m = await new Promise((r) => { w.set(++id, r); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: x, awaitPromise: true, returnByValue: true } })); setTimeout(() => r({}), 15000); }); return m.result?.exceptionDetails ? 'ERR ' + m.result.exceptionDetails.exception?.description?.slice(0, 200) : m.result?.result?.value; };
  const up = () => until(() => ev(`!document.documentElement.hasAttribute('data-booting') || getComputedStyle(document.getElementById('unlock-overlay')).display !== 'none'`), 20000); await up();
  return { ev, up, V, ls: (d) => { try { return fs.readdirSync(`${V}/${d}`, { recursive: true }).filter((f) => /^[^.].*\./.test(path.basename(f))).sort(); } catch { return []; } }, hdr: () => fs.existsSync(`${V}/.amelie-vault.json`),
    sync: () => ev(`window.inkwell.triggerTwoway().then((r) => JSON.stringify(r))`), asks: () => ev(`getComputedStyle(document.getElementById('unlock-overlay')).display !== 'none'`),
    unlock: () => ev(`document.getElementById('unlock-pass').value = '${PASS}'; document.getElementById('unlock-btn').click()`), read: (p) => ev(`window.inkwell.readNote('${p}')`) };
};
const stop = () => { for (const a of apps) try { process.kill(-a.pid, 'SIGKILL'); } catch {} X.kill(); srv.close(); }; process.on('exit', stop); setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 90000).unref();
const up = () => [...files.keys()].map((f) => f.replace('/amelie/sync/', '')).filter((f) => !path.basename(f).startsWith('.')).sort(), clear = () => puts.filter(([, b]) => b.includes('SEGRETO')).map(([p]) => p);
try {
  const one = await pc(1, { 'notes/uno.md': 'SEGRETO-uno\n' });
  check('PC 1 encrypts', await one.ev(`window.inkwell.vault.enableEncryption('${PASS}', 'aes', false).then((r) => r.ok)`) === true); await until(() => one.ls('notes').includes('uno.enc'));
  await one.sync(); check('and sends it', up().includes('notes/uno.enc') && files.has('/amelie/sync/.amelie-vault.json') && !clear().length, [up(), clear()]);
  const two = await pc(2, { 'notes/privata.md': 'SEGRETO-due\n', 'notes/disegno.draw': '{"type":"excalidraw","version":2,"elements":[],"appState":{"x":"SEGRETO"},"files":{}}', 'attachments/images/f.png': PNG });
  puts.length = 0; broken = '.amelie-vault.json'; let r = await two.sync(); check('the key header cannot be read: the pass fails, nothing is sent', /"success":false/.test(r) && !puts.length && !two.hdr(), [r, puts.map((p) => p[0])]); broken = '';
  r = await two.sync(); check('PC 2 joins: the password is asked', await until(two.asks), r); await two.up();
  await two.sync(); check('before the password nothing of its own is on the server', !puts.length && up().join() === 'notes/uno.enc', [puts.map((p) => p[0]), up()]);
  check('and its notes are all still here', two.ls('notes').includes('privata.md') && two.ls('attachments').includes('images/f.png'));
  await two.unlock(); check('after it, they go up by themselves, encrypted', await until(() => ['notes/privata.enc', 'notes/disegno.draw.enc', 'attachments/images/f.png.enc', 'notes/uno.enc'].every((f) => files.has('/amelie/sync/' + f))), up());
  check('never in clear, not even for a moment', !clear().length && !up().some((f) => /\.(md|draw|png)$/.test(f)), [clear(), up()]);
  check('the note of PC 1 opens on PC 2', /SEGRETO-uno/.test(await until(() => two.read('uno.md')))); await one.sync(); check('and the other way round', /SEGRETO-due/.test(await until(() => one.read('privata.md'))), one.ls('notes'));
  // — switched off on both, one after the other, as a user with two PCs does
  await one.sync(); await two.sync(); check('PC 2 switches the encryption off', await two.ev(`window.inkwell.vault.disableEncryption('${PASS}').then((r) => r.ok)`) === true); await until(() => two.ls('notes').includes('privata.md'));
  r = []; for (let i = 0; i < 3; i++) { r.push(await two.sync()); await sleep(700); }
  check('the sync does not bring the key back, and asks nothing', await two.asks() === false && !two.hdr() && two.ls('notes').join() === 'disegno.draw,privata.md,uno.md', [r, two.hdr(), two.ls('notes')]);
  check('the server now has the notes of PC 2 as they are', up().includes('notes/privata.md') && !up().some((f) => /^notes.*\.enc$/.test(f)), up());
  await two.ev('location.reload()'); await sleep(1500); await two.up(); check('nor does a restart', await two.asks() === false && /SEGRETO-due/.test(await until(() => two.read('privata.md'))));
  const three = await pc(3, { 'notes/terza.md': 'terza\n' }); await three.sync(); await sleep(900);
  check('a new PC on that server: no password for notes that are in clear', await three.asks() === false && !three.hdr() && three.ls('notes').includes('privata.md') && up().includes('notes/terza.md'), [three.ls('notes'), up()]);
} catch (e) { bad++; console.log('BROKEN', e.stack); } finally { stop(); await sleep(400); fs.rmSync(ROOT, { recursive: true, force: true }); }
console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
