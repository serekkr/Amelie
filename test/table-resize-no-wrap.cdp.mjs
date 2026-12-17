// Dragging a column border in reading mode must not make the text of ANOTHER column wrap.
// At engage the rendered widths are locked into <col>; they used to be Math.round-ed, so a
// column whose text needed 92.09px got 92px and its last word went to a second line
// (found 17/12/2026, fixed 18/12/2026). Also checked: the widths stored on release give
// back the same table when the note is drawn again.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-tablenowrap'; const VAULT = `${HOME}/vault`; const PORT = 9397;
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); } catch { console.log('SKIP: no xvfb-run'); process.exit(0); }
let child = null; process.on('exit', () => { try { if (child) process.kill(-child.pid, 'SIGKILL'); } catch (_) {} });
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 150000);
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
// Many tables with different words, so the columns land on many different fractional widths.
const WORDS = ['ilmj', 'wavy', 'quartz', 'fjord', 'kiwi', 'Ölberg', 'yttrium', 'llama', 'zephyr', 'mint', 'oxbow', 'jib'];
let md = '---\ncreated: 2026-12-18 10:00\n---\n\n# Tabelle\n\n';
for (let t = 0; t < 12; t++) {
  const w = (i) => WORDS[(t * 5 + i) % WORDS.length];
  md += `| ${w(0)} ${w(1)} | ${w(2)} ${w(3)} ${w(4)} | ${w(5)} | ${w(6)} ${w(7)} |\n|---|---|---|---|\n`;
  md += `| ${w(1)} ${w(2)} ${t} | ${w(3)} | ${w(4)} ${w(5)} ${w(6)} | ${w(7)}.${t} |\n`;
  md += `| ${w(8)} | ${w(9)} ${w(10)} | ${w(11)} ${t} | ${w(0)} ${w(2)} |\n\n`;
}
fs.writeFileSync(`${VAULT}/notes/tabelle.md`, md);
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));
child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', ELECTRON, '.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11', '--disable-gpu'],
  { cwd: REPO, env: { ...process.env, HOME, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', ELECTRON_RUN_AS_NODE: undefined }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
let target = null;
for (let i = 0; i < 40 && !target; i++) { await sleep(500); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page' && /index\.html/.test(t.url)); } catch (_) {} }
if (!target) { console.error('no app'); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params) => new Promise(res => { const my = ++id; pending.set(my, m => res(m.result)); ws.send(JSON.stringify({ id: my, method, params })); });
const ev = async x => { const r = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); return r?.result?.value ?? (r?.exceptionDetails ? 'EXC ' + r.exceptionDetails.text : null); };
const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
await sleep(2000);
const ok = []; const check = (n, p, d) => { ok.push(p); console.log(`${p ? 'ok  ' : 'FAIL'}  ${n}${p ? '' : `\n        ${d}`}`); };
await ev(`(() => { const n = state.notes.find(x => /tabelle/.test(x.path || '')); openTab(n); return 1 })()`); await sleep(1500);
await ev(`setViewMode('view')`); await sleep(1200);
const N = await ev(`document.querySelectorAll('#preview-content table').length`);
check('the note shows its 12 tables', N === 12, N);
// Lines in every cell of a table (a cell that wraps has more than one line box).
const lines = i => ev(`(() => { const t = document.querySelectorAll('#preview-content table')[${i}];
  return [...t.querySelectorAll('th,td')].map(c => { const tops = new Set(); const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) { if (!n.textContent.trim() || n.parentElement.closest('.col-resize-handle')) continue;
      const r = document.createRange(); r.selectNodeContents(n); for (const q of r.getClientRects()) if (q.width > 0) tops.add(Math.round(q.top)); }
    return tops.size; }); })()`);
let wraps = [], stored = [], first = [];
for (let i = 0; i < N; i++) first.push(await lines(i));
const firstWrapped = first.flat().filter(n => n > 1).length;
console.log('   cells on two lines before any drag: ' + firstWrapped);
for (let i = 0; i < N; i++) {
  await ev(`document.querySelectorAll('#preview-content table')[${i}].scrollIntoView({ block: 'center' })`); await sleep(150);
  const before = await lines(i);
  // The border handle of column 0: drag it 20px to the right, a real mouse drag.
  const h = await ev(`(() => { const t = document.querySelectorAll('#preview-content table')[${i}]; const hd = t.querySelector('th .col-resize-handle');
    if (!hd) return null; const r = hd.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  if (!h) { wraps.push(`table ${i}: no handle`); continue; }
  await mouse('mousePressed', h[0], h[1]);
  for (let k = 1; k <= 10; k++) { await mouse('mouseMoved', h[0] + k, h[1]); }
  await sleep(50);
  const during = await lines(i);
  await mouse('mouseReleased', h[0] + 10, h[1]); await sleep(100);
  // Columns 2 and 3 were not touched by the drag: none of their cells may gain a line.
  const cols = 4;
  during.forEach((n, c) => { if (c % cols >= 2 && n > before[c]) wraps.push(`table ${i} cell ${c}: ${before[c]} → ${n} lines`); });
  stored.push(await ev(`JSON.stringify(_tableWidthsFor ? _tableWidthsFor(state.currentPath) : JSON.parse(localStorage.getItem(_tableWidthsKey(state.currentPath))||'{}'))`));
}
check('dragging a border wraps no text in the columns it does not touch', wraps.length === 0, wraps.join('; '));
// Drawn again from the stored widths: still no wrapped cell anywhere.
await ev(`setViewMode('edit')`); await sleep(500); await ev(`setViewMode('view')`); await sleep(1200);
const again = [];
for (let i = 0; i < N; i++) { const l = await lines(i); l.forEach((n, c) => { if (c % 4 >= 2 && n > first[i][c]) again.push(`table ${i} cell ${c}: ${first[i][c]} → ${n} lines`); }); }
check('drawn again from the stored widths, the columns the drag did not touch have no more lines than at the start', again.length === 0, again.join('; '));
const bad = ok.filter(x => !x).length;
console.log(`\n${ok.length - bad}/${ok.length} ok`);
process.exit(bad ? 1 : 0);
