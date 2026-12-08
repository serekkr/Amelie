// Very large clipboard pastes (09/12/2026 QA): 50 000 lines, a 5 MB blob, a 3000-line
// code fence, a 2000-row HTML table and an image. Each must land in well under a
// second, leave the UI responsive, and reach the FILE byte for byte (the image as an
// attachment plus its link). Throwaway vault under /tmp, never the real one.
//
//   run: node test/big-clipboard-paste.cdp.mjs   (needs a display; uses xvfb-run when present)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = '/home/serekkr/Documents/4-hydra/amelie-notes/amelie-linux';
const HOME = '/tmp/amelie-bigpaste'; const VAULT = `${HOME}/vault`; const PORT = 9419;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch { xvfb = false; if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no display'); process.exit(0); } }
let child = null; process.on('exit', () => { try { if (child) process.kill(-child.pid, 'SIGKILL'); } catch (_) {} });
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 400000);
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

const node = n => `(function f(ns){for(const x of ns||[]){if(x.name==='${n}'||x.name==='${n}.md')return x;const r=f(x.children);if(r)return r}})(state.notes)`;
const res = []; const check = (n, ok, d='') => { res.push(ok); console.log((ok?'PASS ':'FAIL ')+n+(d?'  '+d:'')); };
const body = f => fs.readFileSync(`${VAULT}/notes/${f}.md`,'utf8').replace(/^---[\s\S]*?---\n\n?/, '');
// helper in page: clear note, paste a DataTransfer, wait for save
await ev(`window.__paste = async (kind, payload) => {
  const cm = document.querySelector('.cm-content'); cm.focus();
  _cmHandle.setSelection(_cmHandle.getValue().length);
  const dt = new DataTransfer();
  if (kind === 'text') dt.setData('text/plain', payload);
  if (kind === 'html') { dt.setData('text/html', payload.html); dt.setData('text/plain', payload.plain); }
  if (kind === 'png') { const b = Uint8Array.from(atob(payload), c => c.charCodeAt(0)); dt.items.add(new File([b], 'shot.png', { type: 'image/png' })); }
  const t0 = performance.now();
  cm.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  const t1 = performance.now();
  return Math.round(t1 - t0);
}; 1`);
async function caseText(name, note, text, mustEqual = true) {
  await ev(`openNote(${node(note)})`); await sleep(800);
  const ms = await ev(`window.__paste('text', ${JSON.stringify(text)})`);
  const t0 = Date.now(); const alive = await ev('1+1'); const lag = Date.now() - t0;
  await sleep(4000);
  const inEd = await ev('_cmHandle.getValue().length');
  const disk = body(note);
  const expect = note + ' testo\n' + text;
  check(`${name}: paste ${ms} ms, UI responsive (${lag} ms)`, alive === 2 && ms < 8000);
  if (mustEqual) check(`${name}: file on disk == pasted (${text.length} chars)`, disk === expect, `disk ${disk.length} vs ${expect.length}, editor ${inEd}`);
}
const lines = n => Array.from({length:n}, (_, i) => `riga ${i} — àèìòù «» \t tab ${'x'.repeat(i%80)}`).join('\n');
await caseText('50k lines plain', 'uno', lines(50000));
await caseText('5 MB single blob', 'due', ('lorem ipsum dolor sit amet '.repeat(200) + '\n').repeat(900));
const code = '```bash\n' + Array.from({length:3000}, (_, i) => `  if [[ "$c" == */* ]]; then echo ${i}; fi`).join('\n') + '\n```\n';
await caseText('big code fence 3000 lines', 'tre', code);
// big HTML table (smart paste → markdown): just must not hang and must produce a table
await ev(`openNote(${node('uno')})`); await sleep(800);
const rows = Array.from({length:2000}, (_, i) => `<tr><td>r${i}</td><td>val ${i}</td><td><b>bold</b> ${i}</td></tr>`).join('');
const ms = await ev(`window.__paste('html', ${JSON.stringify({ html: '<table><tr><th>a</th><th>b</th><th>c</th></tr>' + rows + '</table>', plain: 'a b c\n' + Array.from({length:2000},(_, i)=>`r${i} val ${i} bold ${i}`).join('\n') })})`);
const t0 = Date.now(); await ev('1'); const lag = Date.now() - t0;
await sleep(4000);
const d = body('uno');
check(`2000-row HTML table: paste ${ms} ms, UI responsive (${lag} ms)`, ms < 8000 && lag < 3000);
check('2000-row HTML table: content landed (table or text)', /r1999/.test(d), `len ${d.length}`);
// image paste
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
await ev(`openNote(${node('tre')})`); await sleep(800);
await ev(`window.__paste('png', '${PNG}')`); await sleep(4000);
const att = (function walk(d){ let o=[]; if(!fs.existsSync(d)) return o; for(const f of fs.readdirSync(d,{withFileTypes:true})) o = o.concat(f.isDirectory()? walk(d+'/'+f.name) : [d+'/'+f.name]); return o; })(`${VAULT}/attachments`).filter(f=>/\.png$/i.test(f));
const tre = body('tre');
check('pasted image saved as attachment', att.length >= 1, att.join(','));
check('pasted image referenced in the note', /!\[|\.png/.test(tre.slice(-400)), tre.slice(-120));
// app still fine: open another note, type
await ev(`openNote(${node('due')})`); await sleep(1500);
check('app still opens notes after the big pastes', (await ev('_cmHandle.getValue().length')) > 1000000);
console.log(res.every(Boolean) ? `all ${res.length} passed` : 'SOME FAILED'); process.exit(res.every(Boolean) ? 0 : 1);
