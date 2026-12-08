// One CodeMirror editor serves every note, and it used to keep ONE undo history: in a
// note you had just opened, the first Ctrl+Z undid the load and put the PREVIOUS note's
// text back, which autosave then wrote into the open note's file (found 09/12/2026).
// Opening a note now starts the history afresh (cm-entry loadValue). Also pins that
// Ctrl+Z still undoes what you typed. Throwaway vault under /tmp, never the real one.
//
//   run: node test/undo-across-notes.cdp.mjs     (needs a display; uses xvfb-run when present)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = '/home/serekkr/Documents/4-hydra/amelie-notes/amelie-linux';
const HOME = '/tmp/amelie-undo-across'; const VAULT = `${HOME}/vault`; const PORT = 9418;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch { xvfb = false; if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no display'); process.exit(0); } }
let child = null; process.on('exit', () => { try { if (child) process.kill(-child.pid, 'SIGKILL'); } catch (_) {} });
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 90000);
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
for (const n of ['uno','due','tre']) fs.writeFileSync(`${VAULT}/notes/${n}.md`, `---\ncreated: 2026-08-27 10:00\n---\n\n${n} testo\n`);
fs.mkdirSync(`${HOME}/.local/share/amelie/vpn`, { recursive: true });
fs.writeFileSync(`${HOME}/.local/share/amelie/vpn/amelie.ovpn`, 'client\ndev tun\nproto udp\nremote 10.9.9.9 1194\n');
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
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
const ev = x => send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true }).then(r => r?.exceptionDetails ? "ERR " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text) : r?.result?.value);
await sleep(3000);


const key = async (k, mods=2) => { for (const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code: 'Key'+k.toUpperCase(), windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0), modifiers: mods }); };
const node = n => `(function f(ns){for(const x of ns||[]){if(x.name==='${n}'||x.name==='${n}.md')return x;const r=f(x.children);if(r)return r}})(state.notes)`;
const doc = () => ev('_cmHandle.getValue()');
const res = []; const check = (n, ok, d='') => { res.push(ok); console.log((ok?'PASS ':'FAIL ')+n+(d?'  '+d:'')); };
await ev(`openNote(${node('due')})`); await sleep(800);
await ev(`openNote(${node('uno')})`); await sleep(1000);
await ev(`document.querySelector('.cm-content')?.focus()`);
for (let i=0;i<5;i++){ await key('z'); await sleep(200); }
await sleep(2500);
check('Ctrl+Z in a just-opened note keeps its own text', (await doc()) === 'uno testo\n', JSON.stringify(await doc()));
check('...and the file is untouched', /\n\nuno testo\n$/.test(fs.readFileSync(`${VAULT}/notes/uno.md`,'utf8')));
await ev(`_cmHandle.setSelection(_cmHandle.getValue().length)`);
await send('Input.insertText', { text: 'AGGIUNTO' }); await sleep(400);
check('typing lands', (await doc()).includes('AGGIUNTO'));
await key('z'); await sleep(400);
check('Ctrl+Z undoes what was typed', !(await doc()).includes('AGGIUNTO') && (await doc()).startsWith('uno testo'), JSON.stringify(await doc()));
await key('z', 10); await sleep(400);
check('Ctrl+Shift+Z redoes it', (await doc()).includes('AGGIUNTO'), JSON.stringify(await doc()));
console.log(res.every(Boolean) ? `all ${res.length} passed` : 'SOME FAILED'); process.exit(res.every(Boolean) ? 0 : 1);
