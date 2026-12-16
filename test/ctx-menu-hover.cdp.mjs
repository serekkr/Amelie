// With the right-click menu open, the tree rows under the pointer do NOT light up, the
// right-clicked row stays marked, and the menu acts on THAT row (16/12/2026).
// Real mouse events: :hover cannot be faked from script.
//
//   run: npm run test:ctxhover     (needs xvfb-run: dnf install xorg-x11-server-Xvfb)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const PORT = 9388;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch {
  xvfb = false;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no xvfb-run and no display'); process.exit(0); }
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-ctxhover-'));
const HOME = `${ROOT}/home`, VAULT = `${HOME}/vault`;
const head = '---\ncreated: 2026-10-13 09:00\nmodified: 2026-10-13 09:00\n---\n\n';
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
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
const at = n => ev(`(() => { const r = [...document.querySelectorAll('#file-tree .tree-note')].find(x => x.dataset.path === '${n}.md').getBoundingClientRect(); return JSON.stringify({ x: r.left + 60, y: r.top + r.height / 2 }); })()`).then(JSON.parse);
const move = async n => { const p = await at(n); await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p }); await sleep(300); };
const press = async (p, button) => { for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, ...p, button, clickCount: 1 }); await sleep(300); };
const bg = n => ev(`getComputedStyle([...document.querySelectorAll('#file-tree .tree-note')].find(x => x.dataset.path === '${n}.md')).backgroundColor`);
const marked = () => ev(`[...document.querySelectorAll('.ctx-target')].map(x => x.dataset.path).join() + '|' + (document.getElementById('tree-ctx-outline')?.style.display || 'none')`);

// alpha and beta are in the tree and not open; gamma is the open note.
await ev(`openNote(state.notes.find(n => n.name === 'gamma'))`); await sleep(600);
const plain = await bg('beta'), openBg = await bg('gamma');
await move('beta');
check('menu closed: hovering a row lights it, as always', (await bg('beta')) !== plain);
await move('alpha'); await press(await at('alpha'), 'right');
check('right-click marks the row', (await marked()) === 'alpha.md|block', await marked());

// The menu can cover the rows below: park it aside, its position is not what is tested.
await ev(`(() => { const m = document.getElementById('context-menu'); m.style.left = '700px'; m.style.top = '20px'; })()`);
await move('beta');
check('menu open: hovering ANOTHER row does not light it', (await bg('beta')) === plain, await bg('beta'));
check('...and the right-clicked one is still the marked one', (await marked()) === 'alpha.md|block', await marked());
await move('gamma');
check('the open note keeps its own colour', (await bg('gamma')) === openBg);
await ev(`renderTree()`); await sleep(200);
check('a tree redraw under the menu keeps the mark', (await marked()) === 'alpha.md|block', await marked());

await ev(`document.getElementById('ctx-color').click()`); await sleep(200);
check('opening the colour palette keeps the mark', (await marked()) === 'alpha.md|block', await marked());
await move('beta');
await ev(`document.querySelector('#color-palette-menu .cp-swatch[data-color]:not([data-color=""])').click()`); await sleep(300);
check('the colour goes to the right-clicked note only', (await ev(`String(!!noteColors['alpha.md'] && !noteColors['beta.md'])`)) === 'true', await ev(`JSON.stringify(noteColors)`));
check('menu closed: mark gone', (await marked()) === '|none', await marked());
await move('alpha'); await move('beta');
check('...and hover works again', (await bg('beta')) !== plain);

await press(await at('alpha'), 'right'); await move('beta');
await ev(`document.getElementById('ctx-delete').click()`); await sleep(900);
check('delete removes the right-clicked note, not the hovered one',
  !fs.existsSync(`${VAULT}/notes/alpha.md`) && fs.existsSync(`${VAULT}/notes/beta.md`) && fs.existsSync(`${VAULT}/notes/gamma.md`));

console.log(`\n${results.every(Boolean) ? `all ${results.length}` : `${results.filter(Boolean).length}/${results.length}`} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
