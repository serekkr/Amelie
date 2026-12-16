// Label colours travel with the vault (notes/.amelie-colors.json), so a note coloured on
// one device is coloured on the others, and neither side loses its own (16/12/2026).
//
//   run: npm run test:colorsync     (needs xvfb-run: dnf install xorg-x11-server-Xvfb)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const PORT = 9391;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch {
  xvfb = false;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no xvfb-run and no display'); process.exit(0); }
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-colorsync-'));
const HOME = `${ROOT}/home`, VAULT = `${HOME}/vault`;
const head = '---\ncreated: 2026-10-13 09:00\nmodified: 2026-10-13 09:00\n---\n\n';
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
fs.mkdirSync(`${VAULT}/attachments/pdf`, { recursive: true });
fs.writeFileSync(`${VAULT}/attachments/pdf/doc.pdf`, '%PDF-1.4\n%%EOF\n');
for (const n of ['alpha', 'beta', 'gamma']) fs.writeFileSync(`${VAULT}/notes/${n}.md`, head + `# ${n}\n\nbody-of-${n}\n`);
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
setTimeout(() => { console.error('TIMEOUT\n' + err.slice(-1200)); process.exit(2); }, 90000);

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
const check = (n, pass, detail = '') => { results.push(!!pass); console.log(`${pass ? 'ok  ' : 'FAIL'}  ${n}${pass ? '' : `\n        ${detail}`}`); };
const cdp = (method, params) => new Promise(res => { const my = ++id; pending.set(my, res); ws.send(JSON.stringify({ id: my, method, params })); });
const row = p => `[...document.querySelectorAll('#file-tree .tree-note')].find(x => x.dataset.path === '${p}')`;
const press = async (p, button) => { for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, ...p, button, clickCount: 1 }); await sleep(300); };
const PDF = 'attachments/pdf/doc.pdf';
const ink = p => ev(`(() => { const r = ${row(p)}; return r ? getComputedStyle(r.querySelector('.tree-name')).color : 'no row'; })()`);
const pick = async (p, color) => {
  const at = JSON.parse(await ev(`(() => { const r = ${row(p)}.getBoundingClientRect(); return JSON.stringify({ x: r.left + 60, y: r.top + r.height / 2 }); })()`));
  await press(at, 'right');
  const vis = await ev(`document.getElementById('ctx-color').style.display !== 'none' && document.getElementById('context-menu').style.display === 'block'`);
  await ev(`document.getElementById('ctx-color').click()`);
  await ev(`document.querySelector('#color-palette-menu .cp-swatch[data-color="${color}"]').click()`);
  await sleep(300);
  return vis;
};

const F = `${VAULT}/notes/.amelie-colors.json`;
const file = () => { try { return JSON.parse(fs.readFileSync(F, 'utf8')); } catch (_) { return {}; } };
// What a sync does when the other device wrote last: the whole file is replaced.
const arrives = async o => { fs.writeFileSync(F, typeof o === 'string' ? o : JSON.stringify(o)); await ev(`loadTree()`); await sleep(500); };
const colors = async () => JSON.parse(await ev(`JSON.stringify(noteColors)`));
const set = async (p, c) => { await ev(`setNoteColor('${p}', '${c}')`); await sleep(400); };
const FUT = Date.now() + 60000;

await ev(`localStorage.setItem('amelie-note-colors', JSON.stringify({ 'alpha.md': 'rose' })); localStorage.removeItem('amelie-note-colors-at'); location.reload()`);
await sleep(3000);
check('a colour from before this version ends up in the vault', file()['alpha.md']?.[0] === 'rose', JSON.stringify(file()));

const plain = await ink('gamma.md');
await set('beta.md', 'green');
check('a colour set here is written in the vault', file()['beta.md']?.[0] === 'green' && file()['alpha.md']?.[0] === 'rose', JSON.stringify(file()));

await arrives({ 'gamma.md': ['rose', FUT] });
check('a colour set on the other device shows up here', (await ink('gamma.md')) === 'rgb(224, 117, 138)', await ink('gamma.md'));
check('...and ours survive a file that did not have them', (await colors())['beta.md'] === 'green' && file()['beta.md']?.[0] === 'green' && file()['alpha.md']?.[0] === 'rose', JSON.stringify(file()));

await arrives({ ...file(), 'gamma.md': ['', FUT + 1] });
check('taken off there: off here too', (await ink('gamma.md')) === plain, await ink('gamma.md'));
const old = file();
await set('beta.md', '');
await arrives(old);
check('taken off here: an older file does not bring it back', !(await colors())['beta.md'] && file()['beta.md']?.[0] === '', JSON.stringify(file()));

const before = await colors();
await arrives('{ half a fi');
check('a damaged file: colours kept, file not overwritten', JSON.stringify(await colors()) === JSON.stringify(before) && fs.readFileSync(F, 'utf8') === '{ half a fi');
fs.rmSync(F); await ev(`loadTree()`); await sleep(400);
const w1 = fs.statSync(F).mtimeMs; await sleep(5000);
check('written once more after the 3 s the sync cannot see', fs.statSync(F).mtimeMs > w1 + 3000);
const m = fs.statSync(F).mtimeMs; await ev(`loadTree()`); await ev(`loadTree()`); await sleep(5000);
check('nothing new: the file is not rewritten (no endless syncing)', fs.statSync(F).mtimeMs === m);

console.log(`\n${results.every(Boolean) ? `all ${results.length}` : `${results.filter(Boolean).length}/${results.length}`} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
