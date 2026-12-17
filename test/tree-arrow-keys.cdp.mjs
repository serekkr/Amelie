// Up/down arrows in the notes list: the note below or above opens, the keyboard stays with the
// list, and in the text the arrows still move the caret (serekkr 17/12/2026).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const PORT = 9396;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch {
  xvfb = false;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no xvfb-run and no display'); process.exit(0); }
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-arrows-'));
const HOME = `${ROOT}/home`, VAULT = `${HOME}/vault`;
const head = '---\ncreated: 2026-10-13 09:00\nmodified: 2026-10-13 09:00\n---\n\n';
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n');
// Written again before each case, so every delete starts from the same tree.
const seed = () => {
  fs.rmSync(`${VAULT}/notes`, { recursive: true, force: true }); fs.rmSync(`${VAULT}/attachments`, { recursive: true, force: true });
  for (const d of ['notes/shut', 'notes/dir', 'attachments/pdf/dir', 'attachments/images/dir', 'attachments/pdf', 'attachments/images']) fs.mkdirSync(`${VAULT}/${d}`, { recursive: true });
  for (const n of ['a1', 'a2', 'a3', 'a4', 'a5', 'dir/d1', 'dir/d2', 'dir/d3', 'shut/s1']) fs.writeFileSync(`${VAULT}/notes/${n}.md`, head + `# ${n}\n\nbody ${n}\n`);
  for (const n of ['a2x', 'a3x']) fs.writeFileSync(`${VAULT}/attachments/pdf/${n}.pdf`, PDF);
  for (const n of ['a2y', 'a4y']) fs.writeFileSync(`${VAULT}/attachments/images/${n}.png`, PNG);
  fs.writeFileSync(`${VAULT}/notes/a3d.draw`, '{"type":"excalidraw","elements":[]}');
};
seed();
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
const check = (n, pass, d = '') => { results.push(!!pass); console.log(`${pass ? 'ok  ' : 'FAIL'}  ${n}${pass ? '' : `\n        ${typeof d === 'string' ? d : JSON.stringify(d)}`}`); };

const send = (method, params) => new Promise(res => { const my = ++id; pending.set(my, res); ws.send(JSON.stringify({ id: my, method, params })); });
const key = async (k, n = 1, o = {}) => { for (let i = 0; i < n; i++) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: k === 'ArrowDown' ? 40 : 38, autoRepeat: i > 0, ...o }); } await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k }); await sleep(500); };
const click = async sel => { const b = JSON.parse(await ev(`(() => { const r = ${sel}.getBoundingClientRect(); return JSON.stringify([r.left + 60, r.top + r.height / 2]); })()`)); for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: b[0], y: b[1], button: 'left', clickCount: 1 }); await sleep(600); };
const row = p => `[...document.querySelectorAll('#file-tree .tree-note')].find(e => e.dataset.path === ${JSON.stringify(p)})`;
const folder = p => `[...document.querySelectorAll('#file-tree .tree-folder')].find(e => e.dataset.folder === ${JSON.stringify(p)})`;
const at = () => ev(`JSON.stringify({ path: (getActiveTab() || {}).path || '', lit: [...document.querySelectorAll('#file-tree .tree-note.active')].map(e => e.dataset.path), text: editor.value.includes('body ' + ((getActiveTab() || {}).path || '?').replace(/\\.md$/, '')), tabs: tabs.length, inTree: !!document.activeElement.closest('#file-tree') })`).then(JSON.parse);
const is = async (n, p) => { const a = await at(); check(n, a.path === p && a.lit.length === 1 && a.lit[0] === p && a.text && a.tabs === 1 && a.inTree, a); };

if (await ev(`!${folder('dir')}.classList.contains('open')`)) await click(folder('dir'));
const notes = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('#file-tree .tree-note')].filter(e => e.offsetHeight && /\\.md$/.test(e.dataset.path)).map(e => e.dataset.path))`));
check('setup: dir open, shut closed, PDFs and pictures among the notes', notes.includes('dir/d3.md') && !notes.includes('shut/s1.md') && await ev(`!!${row('attachments/pdf/a2x.pdf')}`), notes);
for (const mode of ['edit', 'preview']) {
  await click(row(notes[0])); await ev(`(setViewMode('${mode}'), 0)`);
  await click(row(notes[0]));
  for (let i = 1; i < notes.length; i++) { await key('ArrowDown'); await is(`${mode}: down -> ${notes[i]}`, notes[i]); }
  await key('ArrowDown'); await is(`${mode}: down on the last one stays there`, notes.at(-1));
  for (let i = notes.length - 2; i >= 0; i--) { await key('ArrowUp'); await is(`${mode}: up -> ${notes[i]}`, notes[i]); }
  await key('ArrowUp'); await is(`${mode}: up on the first one stays there`, notes[0]);
}
check('the closed folder is still closed', await ev(`!${folder('shut')}.classList.contains('open')`));
await key('ArrowDown', 5); await is('key held down for five: stops on the sixth note', notes[5]);
await ev(`(setViewMode('edit'), 0)`); await click(row('a2.md'));
// In the text the arrows belong to the caret.
await click(`document.querySelector('#cm-mount .cm-line')`); await key('ArrowDown'); await key('ArrowUp');
check('with the caret in the text the note does not change', (await at()).path === 'a2.md', await at());
const before = fs.readFileSync(`${VAULT}/notes/a2.md`, 'utf8');
// Unsaved words are saved before moving on.
await send('Input.insertText', { text: 'ZZZ' }); await sleep(200);
await click(row('a2.md')); await key('ArrowDown'); await sleep(500);
check('words just typed are saved in their own note', fs.readFileSync(`${VAULT}/notes/a2.md`, 'utf8').includes('ZZZ') && !fs.readFileSync(`${VAULT}/notes/a3.md`, 'utf8').includes('ZZZ') && (await at()).path === 'a3.md', [before, await at()]);
// Canc after the arrows takes the note they stopped on.
await ev(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })), 0)`); await sleep(1200);
check('Canc deletes the note the arrows stopped on', !fs.existsSync(`${VAULT}/notes/a3.md`) && fs.existsSync(`${VAULT}/notes/a2.md`) && fs.existsSync(`${VAULT}/notes/a4.md`), fs.readdirSync(`${VAULT}/notes`));

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
