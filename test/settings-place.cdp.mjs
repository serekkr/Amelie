// Settings never covers the notes panel (serekkr 08/12/2026); default size 805x765 (692 → 735 → 765 on 09/12/2026).
// folder into the chosen folder, keeps the original, never overwrites ("name (1)").
// Runs on a throwaway vault under /tmp, never the real one.
//
//   run: node test/copy-to.cdp.mjs     (needs a display; uses xvfb-run when present)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-setplace'; const VAULT = `${HOME}/vault`; const PORT = 9395;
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
const geo = () => ev(`(() => { const p = document.querySelector('#settings-modal .modal-panel').getBoundingClientRect();
  const s = document.getElementById('sidebar').getBoundingClientRect();
  return { pl: Math.round(p.left), pw: Math.round(p.width), ph: Math.round(p.height), sr: Math.round(s.right), sw: Math.round(s.width), iw: innerWidth, ih: innerHeight }; })()`);
const winSize = (w, h) => ev(`(async () => { window.resizeTo(${w}, ${h}); await new Promise(r => setTimeout(r, 400)); return innerWidth; })()`);
for (const [w, h] of [[1900, 1040], [1400, 900], [1200, 900]]) {
  await ev(`closeSettings()`);
  const iw = await winSize(w, h);
  await ev(`openSettings()`); await sleep(500);
  const g = await geo();
  console.log(`window ${iw}x${g.ih}:`, JSON.stringify(g));
  say(`${iw}px: Settings does not cover the notes panel`, g.sw < 40 || g.pl >= g.sr, JSON.stringify(g));
  say(`${iw}px: Settings stays inside the window`, g.pl + g.pw <= g.iw, JSON.stringify(g));
  if (g.iw - g.sr - 20 >= 805) say(`${iw}px: default width 805`, g.pw === 805, JSON.stringify(g));
}
const bad = ok.filter(x => !x).length;
console.log(`\n${ok.length - bad}/${ok.length} ok`);
process.exit(bad ? 1 : 0);
