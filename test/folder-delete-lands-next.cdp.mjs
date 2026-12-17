// Deleting a folder that holds the note on screen lands on the next note below the folder
// (the next note in the next folder), not on whatever tab was left — e.g. a drawing in the
// root (serekkr 10/12/2026). Throwaway vault under /tmp.
//
//   run: node test/folder-delete-lands-next.cdp.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-folderdel'; const VAULT = `${HOME}/vault`; const PORT = 9413;

const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch { xvfb = false; if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no display'); process.exit(0); } }
let child = null; process.on('exit', () => { try { if (child) process.kill(-child.pid, 'SIGKILL'); } catch (_) {} });
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 90000);
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
fs.mkdirSync(`${VAULT}/todo/today`, { recursive: true }); fs.mkdirSync(`${VAULT}/todo/upcoming`, { recursive: true });
const z = n => String(n).padStart(2, '0'), loc = d => `${d.getFullYear()}-${z(d.getMonth()+1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`;
const now = new Date(), past = new Date(now - 2*3600e3), dueSoon = new Date(+now + 20*3600e3), dueFar = new Date(+now + 3*86400e3);
// rang 2h ago, due in 20h (the user's case, 09/12/2026)
fs.mkdirSync(`${VAULT}/notes/A`, { recursive: true }); fs.mkdirSync(`${VAULT}/notes/B`, { recursive: true });
fs.writeFileSync(`${VAULT}/notes/A/a1.md`, '---\ncreated: 2026-08-27 10:00\n---\n\na1\n');
fs.writeFileSync(`${VAULT}/notes/A/a2.md`, '---\ncreated: 2026-08-27 10:00\n---\n\na2\n');
fs.writeFileSync(`${VAULT}/notes/B/b1.md`, '---\ncreated: 2026-08-27 10:00\n---\n\nb1\n');
fs.writeFileSync(`${VAULT}/notes/zz-disegno.draw`, '{"strokes":[]}');
fs.writeFileSync(`${VAULT}/notes/zz-root.md`, '---\ncreated: 2026-08-27 10:00\n---\n\nroot\n');
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const eargs = ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic'];
child = xvfb
  ? spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', ELECTRON, ...eargs, '--ozone-platform=x11', '--disable-gpu'],
      { cwd: REPO, env: { ...process.env, HOME, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', ELECTRON_RUN_AS_NODE: undefined, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  : spawn(ELECTRON, eargs, { cwd: REPO, env: { ...process.env, HOME, ELECTRON_RUN_AS_NODE: undefined, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
let target = null;
for (let i = 0; i < 40 && !target; i++) { await sleep(500); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page' && /index\.html/.test(t.url)); } catch (_) {} }
if (!target) { console.error('no app'); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (m, p) => new Promise(res => { const my = ++id; pending.set(my, r => res(r.result)); ws.send(JSON.stringify({ id: my, method: m, params: p })); setTimeout(() => { if (pending.delete(my)) res(null); }, 15000); });
const ev = x => send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }).then(r => r?.result?.value);
await sleep(3000);

await sleep(3000);
const ok = []; const say = (n, p, d = '') => { ok.push(p); console.log(`${p ? 'ok  ' : 'FAIL'}  ${n}${p ? '' : '  — ' + d}`); };
const cur = () => ev(`state.currentPath`);
// open a drawing in the root (as a stray tab), then a note inside folder A
await ev(`_openByPath('zz-disegno.draw')`); await sleep(800);
await ev(`_openByPath('A/a1.md')`); await sleep(800);
say('setup: viewing A/a1.md with a drawing tab open', (await cur()) === 'A/a1.md', await cur());
// a single NOTE delete folds its row away (not gone in one frame) and lands on the next note
const mid = await ev(`(async () => {
  const row = () => document.querySelector('#file-tree [data-path="A/a1.md"], [data-path="A/a1.md"]');
  state.openFolders.add('A'); renderTree(); await new Promise(r => setTimeout(r, 300));
  if (!row()) return { noRowBefore: true, reduced: _reducedMotion() };
  const p = deleteNote(_findNode('A/a1.md'));
  await new Promise(r => setTimeout(r, 70));
  const r = row(); const op = r ? +getComputedStyle(r).opacity : null;
  await p; await new Promise(r => setTimeout(r, 300));
  return { midOpacity: op, goneAfter: !row(), cur: state.currentPath };
})()`);
say('deleting a note: its row is still fading out after 70 ms (not removed in one frame)', mid && mid.midOpacity != null && mid.midOpacity > 0 && mid.midOpacity < 1, JSON.stringify(mid));
say('and is gone afterwards, with the view on the next note (A/a2.md)', mid && mid.goneAfter && mid.cur === 'A/a2.md', JSON.stringify(mid));
// delete folder A (confirm answered yes)
await ev(`(async () => { showConfirmModal = async () => true; await deleteNote(_findNode('A')); })()`); await sleep(1500);
let c = await cur();
say('deleting the folder holding the open note lands on the next note below it (B/b1.md), not on the drawing', c === 'B/b1.md', c);
// a folder NOT holding the open note: the view stays put
fs.mkdirSync(`${VAULT}/notes/C`); fs.writeFileSync(`${VAULT}/notes/C/c1.md`, 'c1\n'); await sleep(1200);
await ev(`(async () => { await loadTree(); await deleteNote(_findNode('C')); })()`); await sleep(1500);
c = await cur();
say('deleting another folder leaves the view on B/b1.md', c === 'B/b1.md', c);
// last folder: B is the only folder; delete it → next note below is the root note, not the drawing
await ev(`(async () => { await deleteNote(_findNode('B')); })()`); await sleep(1500);
c = await cur();
say('deleting the last folder lands on a note (zz-root.md), skipping the drawing', c === 'zz-root.md', c);
// The folder's own rows fade at once with what is inside, and never come back while the
// trash and the reload are still working (serekkr 17/12/2026: "effetto slow").
for (const [inside, p] of [[true, 'D/dd/ss/deep.md'], [false, 'zz-root.md']]) {
  fs.mkdirSync(`${VAULT}/notes/D/dd/ss`, { recursive: true });
  fs.writeFileSync(`${VAULT}/notes/D/keep.md`, 'keep\n'); fs.writeFileSync(`${VAULT}/notes/D/dd/ss/deep.md`, 'deep\n'); await sleep(900);
  const f = await ev(`(async () => {
    for (const k of ['D', 'D/dd', 'D/dd/ss']) state.openFolders.add(k);
    await loadTree(); await _openByPath(${JSON.stringify(p)}); await new Promise(r => setTimeout(r, 600));
    const row = () => document.querySelector('#file-tree [data-folder="D/dd"]');
    if (!row()) return { noRow: true };
    const t0 = performance.now(); let gone = 0, back = false, faded = false, run = true;
    (function look() { const r = row();
      if (r) { if (gone) back = true; for (let e = r; e && e.id !== 'file-tree'; e = e.parentElement) if (+getComputedStyle(e).opacity < 1) faded = true; }
      else if (!gone) gone = performance.now() - t0;
      if (run) requestAnimationFrame(look); })();
    await deleteNote(_findNode('D/dd')); await new Promise(r => setTimeout(r, 400)); run = false;
    return { gone: Math.round(gone), back, faded, cur: state.currentPath, keep: !!document.querySelector('#file-tree [data-path="D/keep.md"]') };
  })()`);
  say(`deleting a folder (${inside ? 'holding' : 'not holding'} the open note): its rows fade, go, and stay gone`, f && f.faded && f.gone > 0 && !f.back && f.keep && !fs.existsSync(`${VAULT}/notes/D/dd`), JSON.stringify(f));
  if (!inside) say('and the open note stays open', f && f.cur === p, JSON.stringify(f));
  console.log('      ', JSON.stringify(f));
}
// Its pictures and PDFs go with it: they live in attachments/, and left behind they came up in
// the root (serekkr 17/12/2026). One that a note elsewhere still uses stays.
{
  const A = `${VAULT}/attachments`;
  for (const d of ['images', 'pdf']) fs.mkdirSync(`${A}/${d}`, { recursive: true });
  for (const f of ['images/own.png', 'images/shared.png', 'images/deep.png', 'pdf/own.pdf', 'images/loose.png', 'images/todo.png']) fs.writeFileSync(`${A}/${f}`, 'x');
  fs.mkdirSync(`${VAULT}/notes/P/sub`, { recursive: true });
  fs.writeFileSync(`${VAULT}/notes/P/p1.md`, '![](attachments/images/own.png)\n![](attachments/images/shared.png)\n[doc](attachments/pdf/own.pdf)\n![](attachments/images/todo.png)\n');
  fs.writeFileSync(`${VAULT}/notes/P/sub/p2.md`, '![](attachments/images/deep.png)\n');
  fs.writeFileSync(`${VAULT}/notes/zz-root.md`, 'root\n![](attachments/images/shared.png)\n');
  fs.writeFileSync(`${VAULT}/todo/today/t1.md`, 'call\n![](attachments/images/todo.png)\n');
  await sleep(1200);
  const r = await ev(`(async () => {
    await loadTree(); state.openFolders.add('P'); renderTree(); await new Promise(r => setTimeout(r, 300));
    const P = _findNode('P'); P.children.push({ type: 'image', path: 'attachments/images/loose.png', name: 'loose.png', attachmentName: 'images/loose.png' });
    const asked = []; showConfirmModal = async m => { asked.push(m); return true; };
    await deleteNote(P); await new Promise(r => setTimeout(r, 900));
    return { asked, rootRows: [...document.querySelectorAll('#file-tree .tree-note')].map(e => e.dataset.path).filter(p => p.startsWith('attachments/')) };
  })()`);
  const gone = ['images/own.png', 'images/deep.png', 'pdf/own.pdf', 'images/loose.png'].filter(f => !fs.existsSync(`${A}/${f}`));
  const kept = ['images/shared.png', 'images/todo.png'].filter(f => fs.existsSync(`${A}/${f}`));
  say('deleting a folder takes the pictures and PDFs only it used, keeps those used elsewhere', gone.length === 4 && kept.length === 2 && !fs.existsSync(`${VAULT}/notes/P`), JSON.stringify({ gone, kept }));
  say('and the question counts them', r && /\(6 files, 1 folder\)/.test(r.asked[0] || ''), JSON.stringify(r));
  say('nothing of theirs turns up in the root', r && !r.rootRows.some(p => /own|deep|loose/.test(p)), JSON.stringify(r));
}
// A single note: the same, and "undo" (Ctrl+Z) brings the note back WITH its pictures.
{
  const A = `${VAULT}/attachments`;
  for (const f of ['images/n-own.png', 'images/n-shared.png', 'pdf/n-own.pdf']) fs.writeFileSync(`${A}/${f}`, 'bytes of ' + f);
  fs.mkdirSync(`${VAULT}/notes/Q`, { recursive: true });
  fs.writeFileSync(`${VAULT}/notes/Q/q1.md`, '![](attachments/images/n-own.png)\n![](attachments/images/n-shared.png)\n[doc](attachments/pdf/n-own.pdf)\n');
  fs.writeFileSync(`${VAULT}/notes/Q/q2.md`, 'other\n![](attachments/images/n-shared.png)\n');
  await sleep(1000);
  const r = await ev(`(async () => {
    await loadTree(); state.openFolders.add('Q'); renderTree(); await new Promise(r => setTimeout(r, 300));
    await _openByPath('attachments/pdf/n-own.pdf'); await _openByPath('Q/q1.md'); await new Promise(r => setTimeout(r, 400));
    await deleteNote(_findNode('Q/q1.md')); await new Promise(r => setTimeout(r, 900));
    return { rows: [...document.querySelectorAll('#file-tree .tree-note')].map(e => e.dataset.path).filter(p => /n-own/.test(p)), tabs: tabs.map(t => t.path), cur: state.currentPath };
  })()`);
  const after = ['images/n-own.png', 'pdf/n-own.pdf', 'images/n-shared.png'].map(f => fs.existsSync(`${A}/${f}`));
  say('deleting a note takes the pictures and PDFs only it used, keeps the shared one', !fs.existsSync(`${VAULT}/notes/Q/q1.md`) && after.join() === 'false,false,true', JSON.stringify(after));
  say('their rows and tabs go too', r && !r.rows.length && !r.tabs.some(p => /n-own/.test(p)) && r.cur === 'Q/q2.md', JSON.stringify(r));
  await ev(`restoreLastDeletedNote()`); await sleep(1200);
  const back = ['images/n-own.png', 'pdf/n-own.pdf'].map(f => fs.existsSync(`${A}/${f}`) && fs.readFileSync(`${A}/${f}`, 'utf8') === 'bytes of ' + f);
  say('undo brings the note back with its pictures and PDF, byte for byte', fs.existsSync(`${VAULT}/notes/Q/q1.md`) && back.every(Boolean), JSON.stringify(back));
  say('and the PDF row is back in the tree', !!(await ev(`!!document.querySelector('#file-tree [data-path="attachments/pdf/n-own.pdf"]')`)));
}
// the question counts notes and folders apart, with the right plurals
const asks = await ev(`(async () => {
  const seen = []; showConfirmModal = async m => { seen.push(m); return false; };
  const f = (p, c) => ({ type: 'folder', path: p, name: p, children: c }), n = p => ({ type: 'note', path: p });
  await deleteNote(f('X', [n('X/a.md'), n('X/b.md'), f('X/s', [n('X/s/c.md')])]));
  await deleteNote(f('X', [n('X/a.md')])); await deleteNote(f('X', [n('X/a.md'), n('X/d.draw')])); await deleteNote(f('X', []));
  const was = window.i18n.getCurrentLang(); await window.i18n.applyLanguage('pl'); seen.push(_plural('tree.n_notes', 3), _plural('tree.n_notes', 5)); await window.i18n.applyLanguage(was);
  return seen; })()`);
say('the folder question says how many notes and folders', Array.isArray(asks) && /\(3 notes, 1 folder\)/.test(asks[0]) && /\(1 note\)/.test(asks[1]) && /\(2 files\)/.test(asks[2]) && !/\(/.test(asks[3]) && asks[4] === '3 notatki' && asks[5] === '5 notatek', JSON.stringify(asks));
// the confirm text no longer talks about the trash
const msg = await ev(`window.i18n.t('tree.delete_folder_n_confirm', { name: 'X', n: 2 })`);
say('the folder confirm does not mention the trash', !/trash|cestino/i.test(msg), msg);
const pass = ok.filter(Boolean).length;
console.log(`\n${pass}/${ok.length} ${pass === ok.length ? 'passed' : ''}`);
process.exit(pass === ok.length ? 0 : 1);
