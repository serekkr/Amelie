// A drawing is saved only when YOU change it, and only in its own file.
//
// Opening one used to rewrite it (so a drawing you only looked at went to the top of
// Recent, and to the server), and the delayed save went to whatever drawing was on screen
// when it fired: going from one to another quickly wrote the first — or an empty sheet —
// over the second. Found on 17/12/2026, a real drawing had been blanked that way.
//
//   run: npm run test:drawsave
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const PORT = 9392;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch {
  xvfb = false;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no xvfb-run and no display'); process.exit(0); }
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-drawsave-'));
const HOME = `${ROOT}/home`, VAULT = `${HOME}/vault`;
const head = '---\ncreated: 2026-10-13 09:00\nmodified: 2026-10-13 09:00\n---\n\n';
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
const rect = (id, x) => ({ id, type: 'rectangle', x, y: 100, width: 80, height: 60, angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 5, versionNonce: 7, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false });
const scene = (...els) => JSON.stringify({ type: 'excalidraw', version: 2, source: 'x', elements: els, appState: {}, files: {} }, null, 2);
const ORIG = { A: scene(rect('a1', 10), rect('a2', 200)), B: scene(rect('b1', 50)), C: scene(rect('c1', 90)), E: '{}' };
for (const n in ORIG) fs.writeFileSync(`${VAULT}/notes/${n}.draw`, ORIG[n]);
fs.writeFileSync(`${VAULT}/notes/nota.md`, '---\ncreated: 2025-05-31 19:50\nmodified: 2025-05-31 19:50\n---\n\n# nota\n');
for (const n of ['A', 'B', 'C', 'E']) fs.utimesSync(`${VAULT}/notes/${n}.draw`, 1.75e9, 1.75e9);
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));

const eargs = ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic'];
const env = { ...process.env, HOME, ELECTRON_RUN_AS_NODE: undefined };
const child = xvfb
  ? spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', ELECTRON, ...eargs, '--ozone-platform=x11', '--disable-gpu'],
      { cwd: REPO, env: { ...env, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  : spawn(ELECTRON, eargs, { cwd: REPO, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
process.on('exit', () => { try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {} fs.rmSync(ROOT, { recursive: true, force: true }); });
let err = ''; child.stderr.on('data', d => { err += d; });
setTimeout(() => { console.error('TIMEOUT\n' + err.slice(-1200)); process.exit(2); }, 240000);

let target = null;
for (let i = 0; i < 40 && !target; i++) {
  await sleep(500);
  try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page' && /index\.html/.test(t.url)); } catch (_) {}
}
if (!target) { console.error('no app\n' + err.slice(-1200)); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const ev = x => new Promise(res => {
  const my = ++id;
  pending.set(my, m => res(m.result?.result?.value ?? JSON.stringify(m.result?.exceptionDetails?.exception?.description || m.result)));
  ws.send(JSON.stringify({ id: my, method: 'Runtime.evaluate', params: { expression: x, awaitPromise: true, returnByValue: true } }));
  setTimeout(() => { if (pending.delete(my)) res('<<timeout>>'); }, 25000);
});
await sleep(1800);

const results = [];
const check = (n, p, d = '') => { results.push(!!p); console.log(`${p ? 'ok  ' : 'FAIL'}  ${n}${p ? '' : `\n        ${typeof d === 'string' ? d : JSON.stringify(d)}`}`); };
const file = n => fs.readFileSync(`${VAULT}/notes/${n}.draw`, 'utf8');
const ids = n => (JSON.parse(file(n)).elements || []).filter(e => !e.isDeleted).map(e => e.id);
const open = n => ev(`(openDrawFile(_findNode('${n}.draw')), 0)`);
const intact = (...ns) => ns.filter(n => file(n) !== ORIG[n]).map(n => [n, ids(n)]);
const reset = async () => { await sleep(2200); for (const n in ORIG) fs.writeFileSync(`${VAULT}/notes/${n}.draw`, ORIG[n]); };

await open('A'); await sleep(5000);
check('opening the first drawing does not rewrite it', !intact('A').length, intact('A'));
await open('B'); await sleep(2500); await open('E'); await sleep(2500);
check('nor the next ones', !intact('A', 'B', 'C', 'E').length, intact('A', 'B', 'C', 'E'));
await reset();
for (const gap of [0, 30, 120, 400, 900, 1400]) {
  for (const n of ['A', 'E', 'B', 'C', 'E', 'A', 'B']) { await open(n); await sleep(gap); }
  await sleep(2500);
  check(`going through them every ${gap} ms leaves every file as it was`, !intact('A', 'B', 'C', 'E').length, intact('A', 'B', 'C', 'E'));
  await reset();
}
// A real stroke, with the mouse.
const box = await ev(`(() => { const r = document.getElementById('canvas-iframe').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
const send = (method, params) => new Promise(res => { const my = ++id; pending.set(my, res); ws.send(JSON.stringify({ id: my, method, params })); });
const mouse = (type, x, y, buttons = 1) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
const key = async k => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, text: type === 'keyDown' ? k : undefined, code: 'Key' + k.toUpperCase(), windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) }); };
const draw = async () => {
  const x = box.x + box.w / 2, y = box.y + box.h / 2;
  await mouse('mousePressed', x, y + 150); await mouse('mouseReleased', x, y + 150, 0); await key('r'); await sleep(150);
  await mouse('mousePressed', x, y); for (let i = 1; i < 8; i++) { await mouse('mouseMoved', x + i * 12, y + i * 9); await sleep(15); } await mouse('mouseReleased', x + 90, y + 70, 0); await sleep(120);
};
await open('C'); await sleep(2500);
await draw(); await sleep(2300);
check('a rectangle drawn by hand is saved', ids('C').length === 2 && ids('C').includes('c1'), ids('C'));
await open('A'); await sleep(2000); await draw(); await open('B'); await sleep(2800);
check('drawn and left at once: saved in ITS file', ids('A').length === 3, ids('A'));
check('...and the drawing you went to is untouched', !intact('B').length, intact('B'));
await open('A'); await sleep(2000); await draw(); await ev(`(async () => { await closeTab(activeTabIdx); })()`); await sleep(2500);
check('drawn and tab closed at once: saved', ids('A').length === 4, ids('A'));
await reset();
await open('A'); await sleep(2000); await draw(); await sleep(2000); await open('B'); await sleep(2000);
await mouse('mousePressed', box.x + box.w / 2, box.y + box.h - 150); await mouse('mouseReleased', box.x + box.w / 2, box.y + box.h - 150, 0);
for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 });
await sleep(2300);
check('Ctrl+Z does not bring the previous drawing into this one', ids('B').join() === 'b1', ids('B'));
await open('C'); await sleep(2000); await draw(); await ev(`deleteNote(_findNode('C.draw'))`); await sleep(2500);
check('a drawing deleted right after a stroke does not come back', !fs.existsSync(`${VAULT}/notes/C.draw`));
// Recent: the date written in the note, not the file's (which the sync moves).
check('a note only brought down by the sync keeps its own date', await ev(`(async () => { await loadTree(); return new Date(_findNode('nota.md').modified).getFullYear(); })()`) === 2025);
await ev(`window.inkwell.writeNote('nota.md', '# nota scritta ora')`);
check('...and one really edited goes first in Recent', await ev(`(async () => { await loadTree(); return _recentFiles()[0].path; })()`) === 'nota.md');

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
