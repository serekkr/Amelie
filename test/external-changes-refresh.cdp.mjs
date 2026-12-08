// Files added, deleted or renamed in the vault from OUTSIDE Amelie (the file manager)
// must show up in the app quickly (serekkr 10/12/2026). Measures, for each kind of
// change, how long until the app's own state sees it. Throwaway vault under /tmp.
//
//   run: node test/external-changes-refresh.cdp.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-extwatch'; const VAULT = `${HOME}/vault`; const PORT = 9411;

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
fs.writeFileSync(`${VAULT}/todo/today/dentista.md`, `---\ncreated: 2026-12-01 10:00\ndue: ${loc(dueSoon)}\nremind: ${loc(past)}\n---\ndentista`);
// rang 2h ago, due in 3 days: the reminder has rung, so it belongs in the bell too
fs.writeFileSync(`${VAULT}/todo/upcoming/lontano.md`, `---\ncreated: 2026-12-01 10:00\ndue: ${loc(dueFar)}\nremind: ${loc(past)}\n---\nlontano`);
fs.writeFileSync(`${VAULT}/todo/today/altro.md`, `---\ncreated: 2026-12-01 10:00\n---\naltro`);
fs.writeFileSync(`${VAULT}/notes/uno.md`, '---\ncreated: 2026-08-27 10:00\n---\n\nuno\n');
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

// Flat list of every path the tree knows about.
const treePaths = () => ev(`(() => { const out = []; const walk = ns => { for (const n of ns || []) { out.push(n.path || n.name); if (n.children) walk(n.children); } }; walk(state.notes); return out; })()`);
const LIMIT = 3000;   // "quickly": within 3 s
async function waitFor(pred) {
  const t0 = Date.now();
  while (Date.now() - t0 < LIMIT + 2000) { if (pred(await treePaths() || [])) return Date.now() - t0; await sleep(100); }
  return null;
}
const has = name => ps => ps.some(p => p && p.endsWith(name));
const gone = name => ps => !ps.some(p => p && p.endsWith(name));
const N = `${VAULT}/notes`;
const check = (label, ms) => say(`${label}${ms != null ? ` (${ms} ms)` : ''}`, ms != null && ms <= LIMIT, ms == null ? 'never seen' : `${ms} ms`);

// 1. a new note dropped in
fs.writeFileSync(`${N}/esterna.md`, 'scritta fuori\n');
check('a note added from outside appears', await waitFor(has('esterna.md')));
// 2. renamed
fs.renameSync(`${N}/esterna.md`, `${N}/rinominata.md`);
check('a note renamed from outside shows the new name', await waitFor(ps => has('rinominata.md')(ps) && gone('esterna.md')(ps)));
// 3. deleted (moved out of the vault, as "move to trash" does)
fs.renameSync(`${N}/rinominata.md`, `${HOME}/cestino-rinominata.md`);
check('a note moved to the trash from outside disappears', await waitFor(gone('rinominata.md')));
// 4. a new folder with a note inside
fs.mkdirSync(`${N}/Cartella Nuova`); fs.writeFileSync(`${N}/Cartella Nuova/dentro.md`, 'dentro\n');
check('a folder with a note, added from outside, appears with its note', await waitFor(has('dentro.md')));
// 5. a note added inside that NEW folder later (watch must cover folders created after start)
await sleep(800);
fs.writeFileSync(`${N}/Cartella Nuova/seconda.md`, 'seconda\n');
check('a note added later inside a folder created after start appears', await waitFor(has('seconda.md')));
// 6. whole folder deleted
fs.rmSync(`${N}/Cartella Nuova`, { recursive: true });
check('a folder deleted from outside disappears', await waitFor(ps => gone('dentro.md')(ps) && gone('seconda.md')(ps)));
// 7. a copied file (cp writes the file in place, no rename)
fs.copyFileSync(`${N}/uno.md`, `${N}/copia di uno.md`);
check('a note copied in from outside appears', await waitFor(has('copia di uno.md')));
// 8. an outside change right after Amelie saved a note itself
const saved = await ev(`(async () => { try { await window.inkwell.writeNote?.('uno.md', '---\\ncreated: 2026-08-27 10:00\\n---\\n\\nuno modificata\\n'); return 'writeNote'; } catch (e) { return 'err ' + e.message; } })()`);
fs.writeFileSync(`${N}/subito-dopo.md`, 'subito\n');
check(`a note added right after Amelie's own save appears [${saved}]`, await waitFor(has('subito-dopo.md')));
// 8b. Amelie's own save does NOT make the tree reload (the watcher skips our own paths)
const loads = await ev(`(async () => { window.__lt = 0; const orig = loadTree; loadTree = async (...a) => { window.__lt++; return orig(...a); }; await window.inkwell.writeNote('uno.md', '---\\ncreated: 2026-08-27 10:00\\n---\\n\\nuno ancora\\n'); await new Promise(r => setTimeout(r, 1500)); loadTree = orig; return window.__lt; })()`);
say('Amelie\'s own save does not reload the tree', loads === 0, `loadTree ran ${loads} times`);
// 9. ToDo added from outside shows in the ToDo list
await ev(`openTodoView()`); await sleep(800);
fs.writeFileSync(`${VAULT}/todo/today/da-fuori.md`, '---\ncreated: 2026-12-10 10:00\n---\nda fuori');
const t0 = Date.now(); let tms = null;
while (Date.now() - t0 < LIMIT + 2000) { if (await ev(`[...document.querySelectorAll('#todo-view .todo-title')].some(e => /da fuori/.test(e.textContent))`)) { tms = Date.now() - t0; break; } await sleep(100); }
check('a ToDo added from outside shows in the ToDo view', tms);

const pass = ok.filter(Boolean).length;
console.log(`\n${pass}/${ok.length} ${pass === ok.length ? 'passed' : ''}`);
process.exit(pass === ok.length ? 0 : 1);
