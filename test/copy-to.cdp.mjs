// "Copy to…" in the tree's context menu (serekkr 08/12/2026): copies a note or a whole
// folder into the chosen folder, keeps the original, never overwrites ("name (1)").
// Runs on a throwaway vault under /tmp, never the real one.
//
//   run: node test/copy-to.cdp.mjs     (needs a display; uses xvfb-run when present)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-copyto'; const VAULT = `${HOME}/vault`; const PORT = 9394;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch { xvfb = false; if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no display'); process.exit(0); } }
let child = null; process.on('exit', () => { try { if (child) process.kill(-child.pid, 'SIGKILL'); } catch (_) {} });
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 90000);
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
fs.writeFileSync(`${VAULT}/notes/uno.md`, '---\ncreated: 2026-08-27 10:00\n---\n\nuno\n');
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const eargs = ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic'];
child = xvfb
  ? spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', ELECTRON, ...eargs, '--ozone-platform=x11', '--disable-gpu'],
      { cwd: REPO, env: { ...process.env, HOME, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', ELECTRON_RUN_AS_NODE: undefined }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  : spawn(ELECTRON, eargs, { cwd: REPO, env: { ...process.env, HOME, ELECTRON_RUN_AS_NODE: undefined }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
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
const ok = []; const say = (n, p, d = '') => { ok.push(p); console.log(`${p ? 'ok  ' : 'FAIL'}  ${n}${p ? '' : '  — ' + d}`); };


// ── Copy to… (serekkr 08/12/2026) ─────────────────────────────────────────────
const seed = `(async () => {
  await window.inkwell.createFolder('A'); await window.inkwell.createFolder('B');
  await window.inkwell.createFolder('A/sub');
  await window.inkwell.writeNote('A/n1.md', 'uno'); await window.inkwell.writeNote('A/sub/n2.md', 'due');
  await loadTree(); return true; })()`;
say('seeded a small vault', await ev(seed) === true);
const find = p => ev(`flattenTree(state.notes).some(x => x.path === ${JSON.stringify(p)})`);
const node = p => `flattenTree(state.notes).find(x => x.path === ${JSON.stringify(p)})`;
await ev(`copyNodeTo(${node('A/n1.md')}, 'B')`);
say('a note copied into another folder keeps its name', await find('B/n1.md') === true);
say('and the original is still there', await find('A/n1.md') === true);
say('with the same content', await ev(`window.inkwell.readNote('B/n1.md')`) === 'uno');
await ev(`copyNodeTo(${node('A/n1.md')}, 'A')`);
say('copied into its own folder it becomes "n1 (1)"', await find('A/n1 (1).md') === true);
await ev(`copyNodeTo(folderNodeAtPath(state.notes, 'A'), 'B')`);
say('a folder is copied whole', await ev(`!!folderNodeAtPath(state.notes, 'B/A/sub')`) === true && await find('B/A/sub/n2.md') === true);
say('with its notes content', await ev(`window.inkwell.readNote('B/A/sub/n2.md')`) === 'due');
await ev(`copyNodeTo(folderNodeAtPath(state.notes, 'A'), '')`);
say('a folder copied next to itself becomes "A (1)"', await find('A (1)/n1.md') === true);
say('the menu has the Copy to… entry', await ev(`!!document.getElementById('ctx-copy-to')`) === true);
say('and it is translated', await ev(`window.i18n.t('ctx.copy_file')`) !== 'ctx.copy_file');

console.log(`\n${ok.every(Boolean) ? `all ${ok.length} passed` : `${ok.filter(Boolean).length}/${ok.length}`}`);
process.exit(ok.every(Boolean) ? 0 : 1);
