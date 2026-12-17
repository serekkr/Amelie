// Deleting what is on screen lands on the item BELOW it in the same folder, or the one above
// when it was the folder's last; another folder only once this one is empty.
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

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-delnext-'));
const HOME = `${ROOT}/home`, VAULT = `${HOME}/vault`;
const head = '---\ncreated: 2026-10-13 09:00\nmodified: 2026-10-13 09:00\n---\n\n';
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n');
// Written again before each case, so every delete starts from the same tree.
const seed = () => {
  fs.rmSync(`${VAULT}/notes`, { recursive: true, force: true }); fs.rmSync(`${VAULT}/attachments`, { recursive: true, force: true });
  for (const d of ['notes/dir', 'attachments/pdf/dir', 'attachments/images/dir', 'attachments/pdf', 'attachments/images']) fs.mkdirSync(`${VAULT}/${d}`, { recursive: true });
  for (const n of ['a1', 'a2', 'a3', 'a4', 'a5', 'dir/d1', 'dir/d2', 'dir/d3']) fs.writeFileSync(`${VAULT}/notes/${n}.md`, head + `# ${n}\n\nbody ${n}\n`);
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
// What the tree shows, top to bottom, files only.
const rows = () => ev(`JSON.stringify([...document.querySelectorAll('#file-tree .tree-note[data-path]')].filter(e => e.offsetHeight).map(e => e.dataset.path))`).then(JSON.parse);
const fresh = async (others) => {
  seed();
  await ev(`(async () => { clearTimeout(state.saveTimer); tabs.forEach(t => t.isDirty = false); while (tabs.length) await closeTab(0); clearMultiSel(); state.selAnchor = null; await loadTree();
    for (const p of ${JSON.stringify(others)}) { openTab(_findNode(p)); await new Promise(r => setTimeout(r, 150)); } })()`);
  await sleep(250);
  // Both folders' rows have to be on screen for "the one below" to mean anything.
  await ev(`(async () => { const r = document.querySelector('#file-tree .tree-folder'); if (r && ![...document.querySelectorAll('#file-tree .tree-note')].some(e => e.offsetHeight && e.dataset.path.startsWith('dir/'))) { r.click(); await new Promise(r => setTimeout(r, 300)); } })()`);
};
const row = p => `[...document.querySelectorAll('#file-tree .tree-note')].find(e => e.dataset.path === ${JSON.stringify(p)})`;
const del = how => how === 'Canc'
  ? ev(`(document.activeElement?.blur?.(), document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })), 0)`)
  : ev(`(async () => { document.getElementById('ctx-delete').click(); })()`);
const onScreen = () => ev(`(getActiveTab() || {}).path || ''`);

for (const others of [[], ['a1.md', 'a5.md']]) {
  for (const how of ['Canc', 'menu']) {
    await fresh(others);
    const all = await rows();
    for (const p of all) {
      if (others.length && others.includes(p)) continue;
      await fresh(others);
      const r = (await rows()).filter(x => x.startsWith('dir/') === p.startsWith('dir/')), k = r.indexOf(p), want = r[k + 1] || r[k - 1];
      await ev(`(${row(p)}.click(), 0)`); await sleep(350);
      const opened = await onScreen();
      if (how === 'menu') await ev(`(state.contextTarget = _findNode(${JSON.stringify(p)}), 0)`);
      await del(how); await sleep(900);
      const got = await onScreen();
      check(`${how}, ${others.length ? 'other tabs open' : 'one tab'}: delete ${p} -> ${want}`, opened === p && got === want, { opened, got });
    }
  }
}
// Several at once: the first one left below them.
await fresh(['a1.md', 'a5.md']);
await ev(`(${row('a3.md')}.click(), 0)`); await sleep(350);
await ev(`(async () => { for (const p of ['a3.md', 'a3d.draw', 'attachments/pdf/a3x.pdf']) state.multiSel.add(p); const o = window.showConfirmModal; window.showConfirmModal = async () => true; await deleteTreeSelection(); window.showConfirmModal = o; })()`); await sleep(900);
check('three selected, deleted together -> a4.md', (await onScreen()) === 'a4.md', await onScreen());

// The same PDF used by notes of two folders is listed in both: deleting it from the lower
// one must not jump up to the first.
await fresh(['a5.md']);
const two = await ev(`(async () => {
  const pdf = _findNode('attachments/pdf/a3x.pdf'); const dir = state.notes.find(n => n.type === 'folder');
  dir.children.splice(1, 0, { ...pdf }); renderTree();
  const rs = [...document.querySelectorAll('#file-tree .tree-note')].filter(e => e.dataset.path === pdf.path); rs[rs.length - 1].click(); await new Promise(r => setTimeout(r, 400)); return rs.length; })()`);
await del('Canc'); await sleep(900);
check('a PDF listed in two folders, deleted from the lower one -> a4.md', two === 2 && (await onScreen()) === 'a4.md', [two, await onScreen()]);
// With a search on, "below" is what is below in the list on screen.
await fresh([]);
await ev(`(async () => { searchInput.value = 'a2'; searchInput.dispatchEvent(new Event('input')); await new Promise(r => setTimeout(r, 500)); ${row('a2.md')}.click(); await new Promise(r => setTimeout(r, 300)); })()`);
const list = await rows(); const below = list[list.indexOf('a2.md') + 1];
await del('Canc'); await sleep(900);
check('with a search on -> the next of the filtered list', !!below && (await onScreen()) === below, [list, await onScreen()]);
await ev(`(searchInput.value = '', searchInput.dispatchEvent(new Event('input')), 0)`);
// The folder's only note: nothing left there, so the view goes on to the next one down.
await fresh([]);
await ev(`(async () => { for (const p of ['dir/d1.md', 'dir/d2.md']) await deleteNote(_findNode(p)); ${row('dir/d3.md')}.click(); await new Promise(r => setTimeout(r, 300)); })()`);
const left = await rows();
await del('Canc'); await sleep(900);
check('the only note of a folder -> a note outside it', left.includes('dir/d3.md') && !/^(dir\/|$)/.test(await onScreen()), [left, await onScreen()]);
// An item that is NOT on screen: the view stays where it is.
await fresh(['a1.md']);
await ev(`(async () => { state.contextTarget = _findNode('attachments/pdf/a2x.pdf'); document.getElementById('ctx-delete').click(); })()`); await sleep(900);
check('deleting something else leaves the note on screen alone', (await onScreen()) === 'a1.md', await onScreen());

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
