// Load: 784 notes with 100 versions each (78,400 files), in the real app, on the real disk.
// How long a save, the list, Settings, encryption take. (needs xvfb-run; PORT=, APP=<unpacked binary>)
import fs from 'node:fs';
import { spawn, execSync, execFileSync } from 'node:child_process';
const REPO = process.cwd(), APP = process.env.APP || '', PORT = Number(process.env.PORT) || 9439;
const HOME = `${process.env.HOME}/.cache/amelie-load-test-${PORT}`, VAULT = `${HOME}/vault`, N = `${VAULT}/notes`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); } catch { console.log('SKIP: no xvfb-run'); process.exit(0); }
const results = [];
const check = (name, pass, detail = '') => { results.push(!!pass); console.log(`${pass ? 'ok  ' : 'FAIL'}  ${name}${pass ? '' : `\n        ${JSON.stringify(detail)}`}`); };
const until = async (f, ms = 6000) => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await f(); if (v) return v; await sleep(80); } return v; };
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${N}/prove/node_modules/x`, { recursive: true });
const put = (p, d) => fs.writeFileSync(`${N}/${p}`, d), get = (p) => { try { return fs.readFileSync(`${N}/${p}`, 'utf8'); } catch { return null; } };
put('nota.md', '---\ncreated: 2026-09-01 10:00\n---\n\nUna nota.\n');
put('prove/hello.py', 'def ciao(nome):\n    # saluta\n    print("ciao", nome)\n\nciao("Torino")\n');
put('prove/win.txt', 'uno\r\ndue\r\n'); put('prove/altro.sh', 'echo hi\n'); put('prove/latin.txt', Buffer.from([0x63, 0xe8]));
put('prove/node_modules/x/i.js', '1'); put('schizzo.draw', '{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}');
const VD = `${VAULT}/.amelie-versions`, NOTES = 784, EACH = 100, base = Date.now() - 200 * 600000;
for (let i = 0; i < NOTES; i++) {
  const p = `c${i % 30}/n${i}.md`, size = i % 20 ? 2800 : 12000; fs.mkdirSync(`${N}/c${i % 30}`, { recursive: true });
  put(p, `---\ncreated: 2026-09-01 10:00\n---\n\nnota ${i}\n`); fs.mkdirSync(`${VD}/${p}`, { recursive: true });
  for (let k = 0; k < EACH; k++) { const t = base + k * 600000; fs.writeFileSync(`${VD}/${p}/${t}-${t}.ver`, `testo ${i} versione ${k}\n`.padEnd(size, 'parola ')); }
}
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false }, versionsMax: 100 }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));
const bin = APP || `${REPO}/node_modules/electron/dist/electron`;
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', bin, ...(APP ? [] : ['.']), `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11', '--disable-gpu'],
  { cwd: REPO, env: { ...process.env, HOME, AMELIE_TEST: '1', ELECTRON_RUN_AS_NODE: undefined, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', DBUS_SESSION_BUS_ADDRESS: 'disabled:' }, detached: true, stdio: 'ignore' });
const stop = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
setTimeout(() => { console.error('TIMEOUT'); stop(); process.exit(2); }, 110000);
const connect = async (t) => {
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pend = new Map(), errors = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description?.split('\n').slice(0, 2).join(' ')); pend.get(m.id)?.(m); pend.delete(m.id); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (x) => { const m = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); return m.result?.exceptionDetails ? 'ERR ' + m.result.exceptionDetails.exception?.description?.split('\n')[0] : m.result?.result?.value; };
  return { ws, send, ev, errors };
};
const list = async () => { try { return await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); } catch { return []; } };
try {
  const target = await until(async () => (await list()).find((t) => t.type === 'page' && /index\.html/.test(t.url)), 30000);
  if (!target) throw new Error('app did not start');
  const { send, ev, errors } = await connect(target); await send('Runtime.enable');
  await until(() => ev(`typeof loadTree === 'function' && !document.documentElement.hasAttribute('data-booting') && !!document.querySelector('.tree-note')`), 20000);
  await ev(`state.openFolders.add('prove'); loadTree()`); await sleep(300);
  const row = (p) => `[...document.querySelectorAll('.tree-note')].find((e) => e.dataset.path === ${JSON.stringify(p)})`;
  const click = async (p) => { await ev(`${row(p)}.click()`); await sleep(350); };
  const doc = () => ev(`_codeEd.view.state.sliceDoc()`);
  const caret = (pos) => ev(`(() => { const v = _codeEd.view; v.focus(); v.dispatch({ selection: { anchor: ${pos} } }); return v.hasFocus; })()`);
  const key = async (k, code, vk, modifiers = 0) => { for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, modifiers }); };
  const type = (t) => send('Input.insertText', { text: t });
  const rows = () => ev(`[...document.querySelectorAll('.tree-note')].map((e) => e.innerText.replace(/\\s+/g, ' '))`);

  const V = `window.inkwell.versions`, time = async (x) => { const t = performance.now(); const r = await ev(x); return [Math.round(performance.now() - t), r]; };
  const count = () => fs.readdirSync(VD, { recursive: true }).filter((f) => /\.ver(\.enc)?$/.test(f)).length;
  // The longest the app does not answer while something runs.
  const during = async (x) => { let on = true, worst = 0; const beat = (async () => { while (on) { const [t] = await time(`window.inkwell.versions.list('nota.md').then(() => 1)`); worst = Math.max(worst, t); await sleep(20); } })(); const [ms, r] = await time(x); on = false; await beat; return { ms, worst, r }; };
  const say = (k, v) => console.log(`      ${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
  const saves = []; for (let i = 0; i < 100; i++) saves.push((await time(`window.inkwell.writeNote('c${i % 30}/n${i}.md', 'nuovo ${i}').then(() => 1)`))[0]);
  saves.sort((a, b) => a - b); say('save, median / worst ms', [saves[50], saves[99]]);
  check('saving a note with 100 versions: quick', saves[50] < 60 && saves[99] < 400, saves.slice(-5));
  const l = await ev(`${V}.list('c5/n5.md')`); check('still 100: the new one in, the oldest out', l.length === 100 && l.at(-1).time === base + 600000 && (await ev(`${V}.read('c5/n5.md', ${JSON.stringify(l[0].id)})`)).includes('nota 5'), [l.length, l.at(-1)]);
  await ev(`state.openFolders.add('c7'); loadTree()`); await sleep(400);
  const [tOpen] = await time(`openVersions(_findNode('c7/n7.md'))`); await until(() => ev(`document.querySelectorAll('.versions-row').length === 100`));
  say('window with 100 versions, ms', tOpen); check('the window shows all 100', tOpen < 700 && await ev(`document.querySelectorAll('.versions-row').length`) === 100, tOpen);
  const old = await ev(`(() => { const r = [...document.querySelectorAll('.versions-row')].at(-1); r.scrollIntoView(); r.click(); return 1; })()`); await sleep(400);
  check('the oldest can be read', /testo 7 versione 0?1?\b/.test(await ev(`document.getElementById('versions-text').textContent`)), old);
  const want = (await ev(`document.getElementById('versions-text').textContent`)).slice(0, 18); await ev(`document.getElementById('versions-restore').click()`);
  check('and restored, at the limit', await until(() => (get('c7/n7.md') || '').includes(want)) && (await ev(`${V}.list('c7/n7.md')`)).length === 100, want);
  const [tInfo, info] = await time(`${V}.info()`); say('Settings, ms', tInfo); say('versions / MB', [info.count, Math.round(info.bytes / 1048576)]); check('Settings opens quickly', tInfo < 1500 && info.count === NOTES * EACH + (await ev(`${V}.list('nota.md')`)).length, [tInfo, info]);
  const e = await during(`window.inkwell.vault.enableEncryption('prova-prova-1').then(() => 1, (x) => String(x))`); say('encryption on: ms / app stuck for', [e.ms, e.worst]);
  const names = fs.readdirSync(VD, { recursive: true }).filter((f) => /\.ver/.test(f)); check('all encrypted, none lost, none in clear', names.length === info.count && names.every((f) => f.endsWith('.ver.enc')), [names.length, e.r]);
  const off = `window.inkwell.vault.disableEncryption('prova-prova-1')`;
  const d = await during(`(async () => { const a = ${off}; await new Promise((r) => setTimeout(r, 1500)); const b = await ${off}, c = await window.inkwell.vault.enableEncryption('altra-altra-2'); await window.inkwell.writeNote('nota.md', 'scritta intanto'); return [b.code, c.code, (await a).ok]; })()`);
  check('a second one meanwhile is refused; a note written meanwhile is saved', JSON.stringify(d.r) === '["BUSY","BUSY",true]' && (get('nota.md') || '').includes('scritta intanto'), d); say('encryption off: ms / app stuck for', [d.ms, d.worst]);
  check('back in clear, none lost', count() >= info.count && count() <= info.count + 1 && names.length > 0 && !fs.readdirSync(VD, { recursive: true }).some((f) => f.endsWith('.enc')) && (await ev(`${V}.read('c9/n9.md', (await ${V}.list('c9/n9.md'))[50].id)`.replace(/^/, '(async () => ').replace(/$/, ')()'))).startsWith('testo 9 versione'), [count(), d.r]);
  const k = await during(`${V}.keep(10).then(() => 1)`); say('from 100 to 10: ms / app stuck for', [k.ms, k.worst]); check('from 100 to 10', k.worst < 400 && count() <= NOTES * 10 + 5 && count() >= NOTES * 10, count());
  const c = await during(`${V}.clear().then(() => 1)`); say('delete all: ms / app stuck for', [c.ms, c.worst]); check('deleting them all does not hold the app', c.worst < 300, c); check('all deleted, notes untouched', count.call ? !fs.existsSync(VD) && (get('c9/n9.md') || '').includes('nuovo 9') : false);
  // The notes themselves are converted in one go, each one safe on disk before the next: that wait
  // is there without versions too, and the versions must not add to it.
  const e0 = await during(`window.inkwell.vault.enableEncryption('prova-prova-1').then((r) => r.ok)`), d0 = await during(`window.inkwell.vault.disableEncryption('prova-prova-1').then((r) => r.ok)`);
  say('without versions, on / off: app stuck for', [e0.worst, d0.worst]);
  check('78,400 versions do not make the app wait longer than none', e0.r && d0.r && e.worst < e0.worst * 1.5 + 400 && d.worst < d0.worst * 1.5 + 400, [e, d, e0, d0]);
  check('no errors in the page', errors.length === 0, errors);
} catch (e) { check('run', false, e.stack); } finally { stop(); await sleep(300); fs.rmSync(HOME, { recursive: true, force: true }); }
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
