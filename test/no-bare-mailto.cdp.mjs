// A bare `x@y.z` (a password, more often than not) is plain text in reading mode, not a
// mailto: link; links written on purpose still work (16/12/2026).
//
//   run: npm run test:mailto     (needs xvfb-run: dnf install xorg-x11-server-Xvfb)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const PORT = 9390;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch {
  xvfb = false;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no xvfb-run and no display'); process.exit(0); }
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-mailto-'));
const HOME = `${ROOT}/home`, VAULT = `${HOME}/vault`;
const head = '---\ncreated: 2026-10-13 09:00\nmodified: 2026-10-13 09:00\n---\n\n';
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
fs.mkdirSync(`${VAULT}/attachments/pdf`, { recursive: true });
fs.writeFileSync(`${VAULT}/attachments/pdf/doc.pdf`, '%PDF-1.4\n%%EOF\n');
for (const n of ['alpha', 'beta', 'gamma']) fs.writeFileSync(`${VAULT}/notes/${n}.md`, head + `# ${n}\n\nbody-of-${n}\n`);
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
setTimeout(() => { console.error('TIMEOUT\n' + err.slice(-1200)); process.exit(2); }, 90000);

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
const check = (n, pass, detail = '') => { results.push(!!pass); console.log(`${pass ? 'ok  ' : 'FAIL'}  ${n}${pass ? '' : `\n        ${detail}`}`); };
const body = ['P@ss1.x2 in a line', '', '| User | Password |', '| --- | --- |', '| root | Ab@9c9d.. |', '| adm | P@ss1.x2 |', '| esc | a\\_b@c.d1 |', '',
  '[write me](mailto:me@site.com) and <you@site.com>', '', 'https://site.com/a'].join('\n');
await ev(`(async () => { await inkwell.writeNote('mail.md', ${JSON.stringify(body)}); await loadTree(); await openNote(findNote(state.notes, 'mail.md')); setViewMode('preview'); })()`);
await sleep(900);
const links = JSON.parse(await ev(`JSON.stringify([...previewContent.querySelectorAll('a[href]')].map(a => a.getAttribute('href')))`));
check('only the links written on purpose are links', JSON.stringify(links) === JSON.stringify(['mailto:me@site.com', 'mailto:you@site.com', 'https://site.com/a']), JSON.stringify(links));
const cells = JSON.parse(await ev(`JSON.stringify([...previewContent.querySelectorAll('td:nth-child(2)')].map(c => c.textContent.replace(/\\u200b/g, '').trim()))`));
check('the passwords read exactly as written', cells[0] === 'Ab@9c9d..' && cells[1] === 'P@ss1.x2' && cells[2] === 'a_b@c.d1', JSON.stringify(cells));
check('outside a table too', (await ev(`previewContent.textContent`)).includes('P@ss1.x2 in a line'));
check('the file is not touched by reading it', fs.readFileSync(`${VAULT}/notes/mail.md`, 'utf8').includes(body));

console.log(`\n${results.every(Boolean) ? `all ${results.length}` : `${results.filter(Boolean).length}/${results.length}`} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
