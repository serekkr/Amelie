// Pressing Sync and Backup in the toolbar, against a fake WebDAV server and a local folder: at no
// moment are there two boxes, one above the other (serekkr 01/01/2027).
//   [APP=<packaged app>] node test/sync-one-box.cdp.mjs
import fs from 'node:fs'; import http from 'node:http'; import { spawn } from 'node:child_process';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), PORT = 9471, DAV = 8123, D = ':171';
const HOME = '/tmp/amelie-onebox', V = `${HOME}/vault`, L = `${HOME}/.local/share/amelie`;
// The smallest WebDAV server that will do: folders and files in memory.
const dirs = new Set(['/dav']), files = new Map(), esc = (x) => x.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);
const row = (p, f) => `<d:response><d:href>${esc(encodeURI(p))}${f ? '' : '/'}</d:href><d:propstat><d:prop><d:getlastmodified>${(f?.at || new Date(0)).toUTCString()}</d:getlastmodified><d:getetag>"${f?.tag || 0}"</d:getetag>${f ? `<d:resourcetype/><d:getcontentlength>${f.b.length}</d:getcontentlength>` : '<d:resourcetype><d:collection/></d:resourcetype>'}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
const srv = http.createServer((q, a) => { const c = []; q.on('data', (x) => c.push(x)); q.on('end', () => {
  const p = decodeURIComponent(new URL(q.url, 'http://x').pathname).replace(/\/+$/, ''), up = p.slice(0, p.lastIndexOf('/')), say = (n, b = '') => { a.writeHead(n, { 'Content-Type': 'application/xml' }); a.end(b); };
  if (q.method === 'PROPFIND') { if (!dirs.has(p) && !files.has(p)) return say(404); const kid = (x) => q.headers.depth !== '0' && (q.headers.depth === '1' ? x.slice(0, x.lastIndexOf('/')) === p : x.startsWith(p + '/')); return say(207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${files.has(p) ? row(p, files.get(p)) : row(p)}${[...dirs].filter(kid).map((x) => row(x)).join('')}${[...files].filter(([x]) => kid(x)).map(([x, f]) => row(x, f)).join('')}</d:multistatus>`); }
  if (q.method === 'MKCOL') { if (dirs.has(p)) return say(405); if (!dirs.has(up)) return say(409); dirs.add(p); return say(201); }
  if (q.method === 'PUT') { if (!dirs.has(up)) return say(409); files.set(p, { b: Buffer.concat(c), at: new Date(), tag: Math.random() }); return setTimeout(() => say(201), 15); }
  if (q.method === 'GET' || q.method === 'HEAD') { const f = files.get(p); if (!f) return say(404); a.writeHead(200, { 'Content-Length': f.b.length }); return a.end(q.method === 'GET' ? f.b : undefined); }
  if (q.method === 'DELETE') { files.delete(p); dirs.delete(p); return say(204); }
  if (q.method === 'MOVE') { const to = decodeURIComponent(new URL(q.headers.destination, 'http://x').pathname); if (!files.has(p)) return say(404); files.set(to, files.get(p)); files.delete(p); return say(201); }
  a.writeHead(200, { DAV: '1', Allow: 'PROPFIND,PUT,GET,DELETE,MKCOL,MOVE' }); a.end();
}); }); srv.listen(DAV, '127.0.0.1');
fs.rmSync(HOME, { recursive: true, force: true }); for (const d of [`${V}/notes`, L, `${HOME}/copie`]) fs.mkdirSync(d, { recursive: true });
for (let i = 0; i < 40; i++) fs.writeFileSync(`${V}/notes/n${i}.md`, `---\ncreated: 2026-09-01 10:00\n---\n\nnota ${i}\n`);
fs.writeFileSync(`${L}/amelie.json`, JSON.stringify({ vaultPath: V, encryption: { enabled: false } }));
const dav = { url: `http://127.0.0.1:${DAV}/dav`, username: 'prova', password: 'finta', remotePath: 'amelie/sync' };
fs.writeFileSync(`${L}/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: true, local: { enabled: true, path: `${HOME}/copie`, archive: true, archiveOnly: true, intervalMinutes: 1440, keepLast: 5 }, twoway: { enabled: true, transport: 'webdav', transportView: 'webdav', webdav: dav, intervalMinutes: 1440, propagateDeletes: true } } }));
let n = 0, bad = 0; const check = (t, ok, d) => { n++; if (!ok) bad++; console.log((ok ? 'ok  ' : 'FAIL') + '  ' + t + (ok ? '' : ' ' + JSON.stringify(d)?.slice(0, 700))); };
const kids = [], run = (c, a, o) => { const k = spawn(c, a, { stdio: 'ignore', detached: true, ...o }); kids.push(k); return k; };
const end = () => { for (const k of kids) try { process.kill(-k.pid, 'SIGKILL'); } catch {} }; process.on('exit', end); setTimeout(() => { console.log('TIMEOUT'); process.exit(2); }, 95000);
run('Xvfb', [D, '-screen', '0', '1400x900x24']); await sleep(900);
const app = process.env.APP || `${process.cwd()}/node_modules/electron/dist/electron`;
run(app, [...(process.env.APP ? [] : ['.']), `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11', '--disable-gpu'], { env: { ...process.env, HOME, DISPLAY: D, WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11', XDG_CONFIG_HOME: '', XDG_DATA_HOME: '' } });
try {
  let t; for (let i = 0; i < 60 && !t; i++) { await sleep(400); try { t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => /index\.html/.test(x.url)); } catch {} }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; }); let id = 0; const pend = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m); };
  const ev = (x) => new Promise((r) => { const i = ++id; pend.set(i, (m) => r(m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description)); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: x, awaitPromise: true, returnByValue: true } })); });
  await sleep(4500);
  const snap = async (f) => { if (!process.env.SHOTS) return; const i = ++id, r = await new Promise((k) => { pend.set(i, k); ws.send(JSON.stringify({ id: i, method: 'Page.captureScreenshot' })); }); fs.writeFileSync(`${process.env.SHOTS}/${f}.png`, Buffer.from(r.result.data, 'base64')); };
  const press = (btn, secs) => ev(`(async () => { const T = document.getElementById.bind(document), seen = []; const look = () => { const a = T('amelie-toast')?.classList.contains('shown') ? T('amelie-toast').textContent.replace(/\\d+/g, '#') : '', p = getComputedStyle(T('sync-progress')).display !== 'none' ? T('sync-progress-text').textContent.replace(/\\d+/g, '#') : ''; const k = a + ' | ' + p; if (seen.at(-1) !== k) seen.push(k); };
    const o = new MutationObserver(look); o.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }); T('${btn}').click(); for (let i = 0; i < ${secs} * 20; i++) { look(); await new Promise((r) => setTimeout(r, 50)); } o.disconnect(); return seen; })()`);
  for (let i = 40; i < 300; i++) fs.writeFileSync(`${V}/notes/n${i}.md`, `nota ${i}\n`);
  for (const [name, btn, secs, files] of [['Sync with notes to send', 'btn-sync', 14, true], ['Sync with nothing new', 'btn-sync', 5, false], ['Backup', 'btn-backup-global', 8, false]]) {
    if (files) { setTimeout(() => snap('box1'), 900); setTimeout(() => snap('box2'), 8500); }
    const s = await press(btn, secs); if (process.env.SAY) { console.log(name, s); if (btn === 'btn-sync') console.log(JSON.stringify(await ev(`window.inkwell.triggerTwoway()`)).slice(0, 600)); }
    check(`${name}: only the small box, never the other`, Array.isArray(s) && s.every((x) => x.endsWith(' | ')), s);
    check(`${name}: it never goes away in between`, s.slice(s.findIndex((x) => x !== ' | '), s.findLastIndex((x) => x !== ' | ') + 1).every((x) => x !== ' | '), s);
    check(`${name}: and it ends with the result`, Array.isArray(s) && s.some((x) => /^✓/.test(x)), s);
    if (files) check(`${name}: the files moving are shown`, s.some((x) => /#\/#/.test(x)), s);
    await sleep(3500);
  }
  srv.close(); srv.closeAllConnections(); fs.writeFileSync(`${V}/notes/n1.md`, 'cambiata\n'); const s = await press('btn-sync', 9); if (process.env.SAY) console.log('down', s);
  check('server gone: the box does not stay up for good', s.at(-1) === ' | ' && s.length > 1, s);
} catch (e) { check('run', false, e.stack); }
end(); await sleep(400); fs.rmSync(HOME, { recursive: true, force: true }); console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
