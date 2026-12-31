// "Update now", end to end, with the BUILT app installed in a throwaway home and a server on this
// machine in GitHub's place: a wrong file is never installed, a good one is installed only after
// Amelie has exited, and Amelie reopens. The installer here is a small script that records what it saw
// (NEW=<real .run of a higher version> does it with the real one).
//   run: npm run build && npm run test:updatenow
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path'; import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url'; import { spawn, execFileSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), BUILT = `${REPO}/dist/linux-unpacked`, PORT = +(process.env.PORT || 9460);
const HOME = `/tmp/amelie-updnow-${PORT}`, DATA = `${HOME}/.local/share/amelie`, VAULT = `${HOME}/vault`, UPD = `${DATA}/update`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!fs.existsSync(`${BUILT}/amelie`)) { console.log('SKIP: build the app first'); process.exit(0); }
const MINE = JSON.parse(fs.readFileSync(`${REPO}/package.json`)).version, REAL = process.env.NEW, NEXT = REAL ? /amelie_(.+)\.run$/.exec(REAL)[1] : MINE.replace(/\d+$/, (n) => +n + 1);
const kids = []; const alive = () => { try { return execFileSync('pgrep', ['-f', `^${DATA}/app/amelie`], { encoding: 'utf8' }).trim().split('\n').map(Number); } catch { return []; } };
const stop = () => { for (const p of alive()) try { process.kill(p, 'SIGKILL'); } catch {} for (const k of kids) try { k.kill('SIGKILL'); } catch {} };
process.on('exit', stop); setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 100000).unref();
const T0 = Date.now(); let bad = 0, n = 0; const check = (name, ok, d = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${process.env.TIMES ? ((Date.now() - T0) / 1000).toFixed(1) + "s " : ""}${name}${ok ? '' : '  ' + JSON.stringify(d)?.slice(0, 500)}`); };
const until = async (f, t = 15000) => { const e = Date.now() + t; for (;;) { let v; try { v = await f(); } catch {} if (v) return v; if (Date.now() > e) return null; await sleep(100); } };

fs.rmSync(HOME, { recursive: true, force: true }); fs.mkdirSync(`${VAULT}/notes`, { recursive: true }); fs.mkdirSync(`${HOME}/.local/bin`, { recursive: true }); fs.mkdirSync(DATA, { recursive: true });
execFileSync('cp', ['-a', '--reflink=auto', BUILT, `${DATA}/app`]);
// The reopened copy gets a debugging port of its own: the first one is still being let go.
let port = PORT; const usePort = (p) => { port = p; fs.writeFileSync(`${HOME}/porta`, String(p)); }; usePort(PORT);
const ARGS = `--remote-debugging-port=$(cat "${HOME}/porta") --no-sandbox --password-store=basic --ozone-platform=x11 --disable-gpu`;
fs.writeFileSync(`${HOME}/.local/bin/amelie`, `#!/usr/bin/env bash\nexport APPDIR="${DATA}/app" LD_LIBRARY_PATH="${DATA}/app/usr/lib"\nexec "${DATA}/app/amelie" ${ARGS} "$@"\n`, { mode: 0o755 });
fs.writeFileSync(`${VAULT}/notes/nota.md`, '# nota\n\nprima\n'); fs.writeFileSync(`${VAULT}/notes/prova.py`, 'print(1)\n');
fs.writeFileSync(`${DATA}/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } })); fs.writeFileSync(`${DATA}/settings.json`, JSON.stringify({ language: 'en', autoSaveSeconds: 600, sync: { enabled: false } }));

const fake = Buffer.concat([Buffer.from(`#!/usr/bin/env bash
{ echo "args=$*"; echo "app=$(pgrep -f '^${DATA}/app/amelie' | wc -l)"; echo "appdir=\${APPDIR:-}"; echo "ld=\${LD_LIBRARY_PATH:-}"; grep -c "scritto adesso" "${VAULT}/notes/nota.md"; grep -c 42 "${VAULT}/notes/prova.py"; } > "${HOME}/visto"
exit "$(cat "${HOME}/esito" 2>/dev/null || echo 0)"
`), crypto.randomBytes(6e6)]);
const run = REAL ? fs.readFileSync(REAL) : fake, sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
let mode = 'good', asked = []; const name = `amelie_${NEXT}.run`;
const server = http.createServer((q, r) => {
  asked.push(q.url);
  if (q.url.endsWith('/releases/latest')) return r.end(JSON.stringify({ tag_name: 'v' + (mode === 'same' ? MINE : NEXT), html_url: `https://github.com/serekkr/Amelie/releases/tag/v${NEXT}`, assets: [
    { name: `amelie_${NEXT}.apk`, size: 5, digest: 'sha256:' + sha('x'), browser_download_url: `https://github.com/serekkr/Amelie/releases/download/v${NEXT}/amelie_${NEXT}.apk` },
    { name, size: run.length, ...(mode === 'nodigest' ? {} : { digest: 'sha256:' + sha(run) }), browser_download_url: `https://github.com/${mode === 'elsewhere' ? 'other/Repo' : 'serekkr/Amelie'}/releases/download/v${NEXT}/${name}` }] }));
  if (q.url.startsWith('/serekkr/Amelie/releases/download/')) { r.writeHead(302, { location: mode === 'redirect' ? 'http://localhost:1/x' : '/file' }); return r.end(); }
  if (q.url === '/file') {
    r.writeHead(200, { 'content-length': run.length });
    if (mode === 'cut') { r.write(run.subarray(0, 1e6)); return setTimeout(() => r.destroy(), 200); }
    if (mode === 'slow') { r.write(run.subarray(0, 2e6)); return; }
    if (mode === 'tampered') { const b = Buffer.from(run); b[b.length - 9] ^= 1; return r.end(b); }
    return r.end(run);
  }
  r.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r)); const BASE = `http://127.0.0.1:${server.address().port}`;

const D = 100 + (PORT % 400); kids.push(spawn('Xvfb', [`:${D}`, '-screen', '0', '1400x900x24'], { stdio: 'ignore' })); await sleep(700);
const env = { ...process.env, HOME, DISPLAY: `:${D}`, WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11', DBUS_SESSION_BUS_ADDRESS: 'disabled:', AMELIE_TEST: '1', AMELIE_TEST_UPDATE: BASE }; delete env.ELECTRON_RUN_AS_NODE; delete env.XDG_CONFIG_HOME;
let ws; const errors = [];
async function attach() {
  const t = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })).json()).find((x) => x.type === 'page' && /index\.html/.test(x.url)), 25000); if (!t) throw new Error('no app');
  ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pend = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description?.split('\n')[0]); pend.get(m.id)?.(m); pend.delete(m.id); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) { if (process.env.TIMES) console.log('      no answer:', method, String(params.expression || '').slice(0, 80)); r({}); } }, 4000); });
  await send('Runtime.enable');
  const ev = async (x) => (await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true })).result?.result?.value; ev.send = send;
  await until(() => ev(`typeof flattenTree === 'function' && flattenTree(state.notes).length > 0`)); return ev;
}
const launch = () => { spawn(`${HOME}/.local/bin/amelie`, [], { env, detached: true, stdio: 'ignore' }).unref(); return attach(); };
const outText = `document.getElementById('about-update-result').textContent`, btn = `document.getElementById('btn-get-update')`;
try {
  let ev = await launch();
  await ev(`openSettings()`); await ev(`document.querySelector('[data-tab="about"], [data-settings-tab="about"], #settings-tab-about')?.click()`);
  const ask = async (m) => { mode = m; await ev(`resetAboutUpdateLine(); document.getElementById('btn-check-updates').click()`); await until(() => ev(`/^[✓✗↑]/.test(${outText})`)); await sleep(150); };
  const tryIt = async (m) => { await ask(m); await ev(`${btn}.click()`); await until(() => ev(`!_updating`)); await sleep(150); return { out: await ev(outText), btn: await ev(`${btn}.textContent.trim()`), left: fs.existsSync(UPD) ? fs.readdirSync(UPD) : [], modal: await ev(`document.getElementById('confirm-modal').style.display`) }; };
  asked = []; await sleep(300); check('nothing is asked before the button is pressed', asked.length === 0, asked);
  await ask('same'); check('already the latest: no update button, no link', !/Install update/.test(await ev(`${btn}.textContent`)) && await ev(`document.getElementById('about-update-url').style.display`) === 'none');
  await ask('good');
  check('a new version: the button says "Install update"', await ev(`${btn}.textContent.trim()`) === 'Install update', await ev(`${btn}.textContent`));
  const link = await ev(`(() => { const u = document.getElementById('about-update-url'); return u.style.display !== 'none' && u.getBoundingClientRect().height > 0 && u.textContent; })()`);
  check('with the link to what is new, on GitHub', String(link).includes(`github.com/serekkr/Amelie/releases/tag/v${NEXT}`), link);
  if (process.env.SHOT) fs.writeFileSync(process.env.SHOT, Buffer.from((await ev.send('Page.captureScreenshot')).result.data, 'base64'));
  if (!REAL && !process.env.QUICK) {
    for (const [m, what] of [['tampered', 'a file that was changed'], ['nodigest', 'a release without a digest'], ['elsewhere', 'a file from another place']]) { const r = await tryIt(m); check(`${what}: refused, nothing kept`, (m === 'elsewhere' || /not verified/.test(r.out)) && r.modal !== 'flex' && !r.left.some((f) => /\.run/.test(f)), r); }
    for (const [m, what] of [['cut', 'a download that breaks off'], ['redirect', 'sent to another host']]) { const r = await tryIt(m); check(`${what}: says so, nothing kept`, /failed/.test(r.out) && r.modal !== 'flex' && !r.left.some((f) => /\.run/.test(f)), r); }
    await ask('slow'); await ev(`${btn}.click()`); const pct = await until(() => ev(`/ [1-9]\\d?% /.test(${outText}) && ${outText}`)); check('it shows how far it is', !!pct, await ev(outText));
    await ev(`resetAboutUpdateLine()`); check('still there after leaving About and coming back', /%/.test(await ev(outText)));
    await ev(`${btn}.click()`); await until(() => ev(`!_updating`)); check('Cancel stops it', await ev(outText) === '' && !fs.readdirSync(UPD).length, [await ev(outText), fs.readdirSync(UPD)]);
    check('and none of this installed anything', !fs.existsSync(`${HOME}/visto`) && alive().length > 0);
  }
  await tryIt('good'); check('verified: asks before closing', await ev(`document.getElementById('confirm-modal').style.display`) === 'flex' && /reopen/.test(await ev(`document.getElementById('confirm-modal-msg').textContent`)), await ev(outText));
  await ev(`document.getElementById('confirm-modal-cancel').click()`); await sleep(500); check('"no": Amelie stays open', alive().length > 0 && !fs.existsSync(`${HOME}/visto`));
  await ev(`closeSettings()`); await ev(`openNote(flattenTree(state.notes).find((x) => x.path === 'nota.md'))`); await sleep(500); await ev(`setViewMode('edit')`); await sleep(500);
  await ev(`(() => { const v = document.querySelector('#editor-container .cm-content'); v.focus(); document.execCommand('insertText', false, 'scritto adesso '); })()`);
  await ev(`openNote(flattenTree(state.notes).find((x) => x.path === 'prova.py'))`); await sleep(700); await ev(`(() => { document.querySelector('#code-mount .cm-content').focus(); document.execCommand('insertText', false, '# 42\\n'); })()`);
  const before = alive(); asked = [];
  await ev(`openSettings()`); await ask('good'); await ev(`${btn}.click()`); await until(() => ev(`document.getElementById('confirm-modal').style.display === 'flex'`));
  check('already downloaded: not downloaded twice', !asked.includes('/file'), asked);
  usePort(PORT + 1); await ev(`document.getElementById('confirm-modal-ok').click()`);
  check('Amelie closes', !!await until(() => !alive().some((p) => before.includes(p)), 15000), alive());
  if (REAL) {   // the real launcher has no debugging port: judged from outside
    check('and reopens by itself', !!await until(() => alive().length > 3, 40000), alive()); await sleep(3500);
    const { extractFile } = await import('@electron/asar');
    check('at the new version', JSON.parse(extractFile(`${DATA}/app/resources/app.asar`, 'package.json')).version === NEXT);
    if (process.env.SHOT) execFileSync('import', ['-window', 'root', process.env.SHOT.replace('.png', '-dopo.png')], { env });
    check('the note and the script being written are saved', /scritto adesso/.test(fs.readFileSync(`${VAULT}/notes/nota.md`, 'utf8')) && /42/.test(fs.readFileSync(`${VAULT}/notes/prova.py`, 'utf8')));
    check('nothing of the update left on the disk', !fs.existsSync(UPD), fs.existsSync(UPD) && fs.readdirSync(UPD));
  } else {
    ev = await attach(); check('and reopens by itself', alive().length > 0 && !alive().some((p) => before.includes(p)));
    const seen = fs.readFileSync(`${HOME}/visto`, 'utf8').split('\n');
    check('the installer ran with Amelie closed, without questions', seen[0] === 'args=-y --no-deps' && seen[1] === 'app=0', seen);
    check('in a clean environment', seen[2] === 'appdir=' && !seen[3].includes(DATA), seen);
    check('what was being written was saved first (note and script)', seen[4] === '1' && seen[5] === '1', seen);
    const toast = await until(() => ev(`document.getElementById('amelie-toast')?.textContent || ''`), 6000);
    check('the version did not really change: it says the update failed', /update to .* failed/.test(toast || ''), toast);
  }
  check('the installer is not left behind', !fs.existsSync(`${UPD}/${name}`), fs.existsSync(UPD) && fs.readdirSync(UPD));
  check('the notes are all there', /prima/.test(fs.readFileSync(`${VAULT}/notes/nota.md`, 'utf8')) && /print\(1\)/.test(fs.readFileSync(`${VAULT}/notes/prova.py`, 'utf8')));
  check('no errors in the page', errors.length === 0, errors);
} catch (e) { check('run', false, e.stack); }
stop(); server.close(); await sleep(300); if (!process.env.KEEP) fs.rmSync(HOME, { recursive: true, force: true });
console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
