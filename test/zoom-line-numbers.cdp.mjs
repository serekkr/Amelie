// Zooming the note keeps every line number beside its line (serekkr 17/12/2026: after zooming
// out and in, the numbers were bunched up at the old spacing).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const PORT = 9397;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch {
  xvfb = false;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no xvfb-run and no display'); process.exit(0); }
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-zoomnum-'));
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
  fs.writeFileSync(`${VAULT}/notes/a1.md`, head + '```\nuno\n\ndue\n```\n\nriga\n\nriga\n\n' + 'molte parole che vanno a capo '.repeat(20) + '\nfine\n');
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

const send = (method, params) => new Promise(res => { const my = ++id; pending.set(my, res); ws.send(JSON.stringify({ id: my, method, params })); });
await ev(`(async () => { await _openByPath('a1.md'); setViewMode('edit'); })()`); await sleep(900);
const off = () => ev(`(() => { const L = [...document.querySelectorAll('#cm-mount .cm-line')].map(e => e.getBoundingClientRect().top), N = [...document.querySelectorAll('#cm-mount .cm-lineNumbers .cm-gutterElement')].filter(e => e.offsetHeight && getComputedStyle(e).visibility !== 'hidden'); const tops = N.map(e => e.getBoundingClientRect().top);
  return JSON.stringify({ px: getComputedStyle(document.querySelector('#cm-mount .cm-scroller')).fontSize, lines: L.length, nums: N.length, worst: Math.max(...L.map(t => Math.min(...tops.map(x => Math.abs(x - t))))) }); })()`).then(JSON.parse);
const fine = async n => { const o = await off(); check(`${n} (${o.px})`, o.nums >= o.lines && o.worst < 6, o); };
await fine('at the start');
const wheel = async (dy, n, gap) => { for (let i = 0; i < n; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 400, deltaX: 0, deltaY: dy, modifiers: 2 }); if (gap) await sleep(gap); } await sleep(500); };
const key = async (k, vk, n) => { for (let i = 0; i < n; i++) { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, modifiers: 2, key: k, windowsVirtualKeyCode: vk }); } await sleep(500); };
for (const gap of [0, 40, 250]) {
  await wheel(120, 5, gap); await fine(`Ctrl+wheel out, ${gap} ms apart`);
  await wheel(-120, 8, gap); await fine(`Ctrl+wheel in, ${gap} ms apart`);
  await key('0', 48, 1); await fine('Ctrl+0');
}
await key('-', 189, 3); await fine('Ctrl+-'); await key('=', 187, 6); await fine('Ctrl+='); await key('0', 48, 1); await fine('Ctrl+0');
await key('=', 187, 14); await fine('all the way in'); await key('-', 189, 20); await fine('all the way out'); await key('0', 48, 1); await fine('Ctrl+0');
// Another font has rows of another height too.
await ev(`(() => { const a = loadAppearance(); a.editorFontSize = 19; applyAppearance(a); applyNoteZoom(); })()`); await sleep(600); await fine('font size changed in the settings');
await ev(`(() => { const a = loadAppearance(); a.editorFontSize = 15; a.editorFont = 'spacemono'; applyAppearance(a); applyNoteZoom(); })()`); await sleep(900); await fine('another font');
await ev(`(() => { const a = loadAppearance(); a.editorFont = 'inter'; applyAppearance(a); })()`); await sleep(900); await fine('back to Inter, font only');
// Zoomed while reading, then back to writing.
await ev(`(setViewMode('preview'), 0)`); await sleep(300); await key('-', 189, 4); await ev(`(setViewMode('edit'), 0)`); await sleep(600); await fine('zoomed out in reading mode, then Edit');
await ev(`(setViewMode('preview'), 0)`); await sleep(300); await key('0', 48, 1); await ev(`(setViewMode('edit'), 0)`); await sleep(600); await fine('back to 100% in reading mode, then Edit');

// Row by row, every kind of line, in a short note and down a long one: the middle of each number
// against the middle of the row of text it counts, and no number skipped or repeated.
const mixed = '# Titolo grande\n\n## Titolo medio che continua fino ad andare a capo quando il testo diventa molto grande davvero\n\n### Piccolo\n\n- uno\n- due\n  - tre\n- [ ] da fare\n\n> citazione\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```bash\ndocker exec -it keyGen bash --con-una-riga-molto-lunga-che-va-a-capo /root/license-volume/cartella/altra/cartella/ancora\n# un commento nel codice, lungo abbastanza da andare a capo quando il testo diventa grande, e poi ancora un poco\nls\n```\n\n' + 'molte parole che vanno a capo '.repeat(12) + '\n\n**grassetto** e `codice` nella frase\n\n';
fs.writeFileSync(`${VAULT}/notes/m1.md`, head + mixed); fs.writeFileSync(`${VAULT}/notes/m2.md`, head + mixed.repeat(25)); await ev(`loadTree()`); await sleep(800);
const rowsOf = () => ev(`(() => {
  const gut = [...document.querySelectorAll('#cm-mount .cm-lineNumbers .cm-gutterElement')].filter(e => e.offsetHeight && getComputedStyle(e).visibility !== 'hidden');
  const px = parseFloat(getComputedStyle(document.querySelector('#cm-mount .cm-scroller')).fontSize), bad = []; let seen = 0, prev = null;
  const box = document.querySelector('#cm-mount .cm-scroller').getBoundingClientRect(), lines = [...document.querySelectorAll('#cm-mount .cm-line')].filter(l => { const b = l.getBoundingClientRect(); return b.bottom > box.top && b.top < box.bottom; });
  for (const l of lines) {
    const b = l.getBoundingClientRect(), g = gut.find(e => Math.abs(e.getBoundingClientRect().top - b.top) < 3);
    if (!g) { bad.push(['no number', l.textContent.slice(0, 30)]); continue; }
    const nums = [...g.querySelectorAll('.cm-vlnums > div')];
    for (const n of nums) { if (prev !== null && +n.textContent !== prev + 1) bad.push(['count', prev, n.textContent]); prev = +n.textContent; }
    const R = document.createRange(); R.selectNodeContents(l);
    const mids = []; for (const c of R.getClientRects()) { if (c.width < 1) continue; const m = (c.top + c.bottom) / 2; if (!mids.some(x => Math.abs(x - m) < px * .7)) mids.push(m); }
    if (!mids.length) continue; seen++;
    if (mids.length !== nums.length) { bad.push(['rows', mids.length, 'numbers', nums.length, l.textContent.slice(0, 30)]); continue; }
    mids.sort((x, y) => x - y).forEach((m, i) => { const c = nums[i].getBoundingClientRect(), d = (c.top + c.bottom) / 2 - m; if (Math.abs(d) > px * .35) bad.push(['off', +(d / px).toFixed(2), 'row', i + 1, l.textContent.slice(0, 30)]); });
  }
  return JSON.stringify({ px, seen, bad: bad.slice(0, 8), nbad: bad.length }); })()`).then(JSON.parse);
for (const f of ['m1.md', 'm2.md']) {
  await ev(`(async () => { _noteZoom = 100; applyNoteZoom(); await _openByPath('${f}'); setViewMode('edit'); })()`); await sleep(900);
  for (const z of [100, 60, 80, 130, 160, 220, 100]) for (const where of f === 'm2.md' ? [0, .5, 1] : [0]) {
    await ev(`(() => { const s = document.querySelector('#cm-mount .cm-scroller'); s.scrollTop = (s.scrollHeight - s.clientHeight) * ${where}; })()`); await sleep(250);
    await ev(`(_noteZoom = ${z}, applyNoteZoom(), 0)`); await sleep(500);
    const o = await rowsOf(); check(`${f} at ${z}%, ${['top', 'middle', 'bottom'][where * 2]}: ${o.seen} lines`, o.seen > 3 && !o.nbad, o);
    if (process.env.SHOTS && f === 'm1.md' && z !== 100) fs.writeFileSync(`${process.env.SHOTS}/m-${z}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  }
}

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
