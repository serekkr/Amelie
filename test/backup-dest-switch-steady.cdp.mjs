// Switching between Samba and WebDAV keeps the panel one height: the buttons row and the
// cards below do not jump, and the switch is instant; Local takes only its own room
// (serekkr 10/12/2026).
//
//   run: node test/backup-dest-switch-steady.cdp.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-destswitch'; const VAULT = `${HOME}/vault`; const PORT = 9421;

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
for (const n of ['n1','n2','n3','n4']) fs.writeFileSync(`${VAULT}/notes/${n}.md`, `---\ncreated: 2026-08-27 10:00\n---\n\n${n}\n`);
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
const ok = []; const say = (n, p, d = '') => { ok.push(p); console.log(`${p ? 'ok  ' : 'FAIL'}  ${n}${p ? '' : '  — ' + d}`); };
await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 1300, deviceScaleFactor: 1, mobile: false });
await ev(`openSettings ? openSettings() : document.getElementById('btn-settings').click()`); await sleep(800);
await ev(`document.querySelector('#settings-modal [data-tab="sync"], #settings-modal [data-tab="backup"]')?.click()`); await sleep(600);
const geo = () => ev(`(() => { const y = id => { const e = document.getElementById(id); return e && e.offsetParent ? Math.round(e.getBoundingClientRect().top) : null; }; return { buttons: y('clear-remote-row'), backup: y('bksec-backup'), panelBottom: Math.round(document.getElementById('bksec-remote').getBoundingClientRect().bottom) }; })()`);
const pick = async k => { await ev(`document.querySelector('#remote-kind-seg [data-remote="${k}"]').click()`); await sleep(500); return geo(); };
const s1 = await pick('samba'); const w = await pick('webdav'); const s2 = await pick('samba'); const l = await pick('local'); const w2 = await pick('webdav');
console.log(JSON.stringify({ s1, w, s2, l, w2 }));
say('Samba → WebDAV: the buttons row does not move', s1.buttons === w.buttons, JSON.stringify([s1.buttons, w.buttons]));
say('and the panel ends at the same place', s1.panelBottom === w.panelBottom, JSON.stringify([s1.panelBottom, w.panelBottom]));
say('back to Samba: same again', s2.buttons === s1.buttons && s2.panelBottom === s1.panelBottom);
// Local is its own page (no Sync card) and takes only the room it needs (10/12/2026, "sprecato").
say('Local takes only the room it needs (no empty panel)', l.panelBottom < s1.panelBottom, JSON.stringify([l.panelBottom, s1.panelBottom]));
say('back to WebDAV after Local: unchanged', w2.buttons === w.buttons && w2.panelBottom === w.panelBottom, JSON.stringify([w2, w]));
await ev(`document.querySelector('#remote-kind-seg [data-remote="samba"]').click()`); await sleep(40);
const anim = await ev(`document.querySelectorAll("#remote-kind-stack, #clear-remote-row").length && [...document.querySelectorAll("#remote-kind-stack > *, #clear-remote-row")].flatMap(e => e.getAnimations()).length`);
say('switching is instant, no animation (10/12/2026: "non mi piace la transizione")', anim === 0, String(anim));
const pass = ok.filter(Boolean).length; console.log(`\n${pass}/${ok.length} ${pass === ok.length ? 'passed' : ''}`);
process.exit(pass === ok.length ? 0 : 1);
