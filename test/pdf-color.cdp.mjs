// A PDF in the tree can be given a label colour from the right-click menu, like a note,
// and keeps it across a rename and a restart (16/12/2026).
//
//   run: npm run test:pdfcolor     (needs xvfb-run: dnf install xorg-x11-server-Xvfb)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const PORT = 9389;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch {
  xvfb = false;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no xvfb-run and no display'); process.exit(0); }
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-pdfcolor-'));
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

const plain = await ink(PDF);
check('right-click on a PDF offers "Set color"', (await pick(PDF, 'rose')) === true);
check('the PDF name takes the colour', (await ink(PDF)) === 'rgb(224, 117, 138)', await ink(PDF));
check('only the PDF', (await ev(`JSON.stringify(Object.keys(noteColors))`)) === JSON.stringify([PDF]));
await ev(`commitRename(findNote(state.notes, '${PDF}') || { type: 'pdf', path: '${PDF}', name: 'doc.pdf', attachmentName: 'pdf/doc.pdf' }, 'renamed.pdf')`); await sleep(800);
const P2 = 'attachments/pdf/renamed.pdf';
check('renamed: the colour follows', (await ink(P2)) === 'rgb(224, 117, 138)', await ink(P2) + ' ' + await ev(`JSON.stringify(noteColors)`));
await ev(`renameAttachmentInNote('pdf/renamed.pdf', 'again.pdf', null)`); await ev(`loadTree()`); await sleep(800);
const P3 = 'attachments/pdf/again.pdf';
check('renamed from inside a note: the colour follows', (await ink(P3)) === 'rgb(224, 117, 138)', await ink(P3) + ' ' + await ev(`JSON.stringify(noteColors)`));
await ev(`location.reload()`); await sleep(3000);
check('still there after a restart of the window', (await ink(P3)) === 'rgb(224, 117, 138)', await ink(P3));
await pick(P3, '');
check('"no colour" takes it off', (await ink(P3)) === plain, await ink(P3));

console.log(`\n${results.every(Boolean) ? `all ${results.length}` : `${results.filter(Boolean).length}/${results.length}`} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
