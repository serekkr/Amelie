// Fast use and load, with real keys and mouse: type | fields | undo | load | pdf | clicks | new | text.
//   run: npm run test:heavy     (needs Xvfb)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
import crypto from 'node:crypto'; import { createRequire } from 'node:module';
const MODE = process.argv[2] || 'type';
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-heavy-')), N = path.join(HOME, 'vault/notes');
const sleep = ms => new Promise(r => setTimeout(r, ms)); const results = [];
const check = (name, pass, d = '') => results.push({ name, pass: !!pass, d });
fs.mkdirSync(N, { recursive: true }); fs.mkdirSync(HOME + '/.local/share/amelie', { recursive: true });
fs.writeFileSync(HOME + '/.local/share/amelie/amelie.json', JSON.stringify({ vaultPath: HOME + '/vault', encryption: { enabled: false } }));
const FM = '---\ncreated: 2026-01-02 03:04\nmodified: 2026-01-02 03:04\n---\n\n';
if (MODE === 'load') {
  for (let f = 0; f < 100; f++) { fs.mkdirSync(`${N}/f${f}`); for (let i = 0; i < 30; i++) fs.writeFileSync(`${N}/f${f}/n${f}-${i}.md`, FM + `note ${f} ${i} #tag${i % 7}\n` + 'some words here\n'.repeat(40) + (f === 77 && i === 7 ? 'needleword\n' : '')); }
  for (let b = 0; b < 12; b++) fs.writeFileSync(`${N}/big${b}.md`, FM + `# big${b}\n` + ('| a | b | c |\n|---|---|---|\n' + '| cell text | another | x |\n'.repeat(12) + '\nplain **bold** text with `code`\n\n').repeat(400));
} else for (let k = 0; k < 6; k++) fs.writeFileSync(`${N}/t${k}.md`, FM + `head-t${k}\n`);
if (MODE === 'pdf') {
  const { PDFDocument, StandardFonts } = createRequire(import.meta.url)(REPO + '/node_modules/pdf-lib'); const P = HOME + '/vault/attachments/pdf'; fs.mkdirSync(P, { recursive: true });
  const make = async (file, pages, padMB) => { const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.Helvetica); for (let i = 1; i <= pages; i++) { const g = d.addPage([595, 842]); for (let l = 0; l < 30; l++) g.drawText(`${file} page ${i} line ${l} some ordinary text here`, { x: 50, y: 780 - l * 22, size: 12, font: f }); } if (padMB) await d.attach(crypto.randomBytes(padMB * 1e6), 'pad.bin'); fs.writeFileSync(`${P}/${file}.pdf`, await d.save()); };
  await make('small', 3, 0); await make('other', 5, 0); await make('big', 800, 60);
  fs.writeFileSync(P + '/cut.pdf', fs.readFileSync(P + '/small.pdf').subarray(0, 900)); fs.writeFileSync(P + '/noise.pdf', Buffer.concat([Buffer.from('%PDF-1.7\n'), crypto.randomBytes(50000)])); fs.writeFileSync(P + '/empty.pdf', '');
}
const D = 400 + process.pid % 500, PORT = 9600 + ({ type: 0, fields: 1, undo: 2, load: 3, pdf: 4, clicks: 5, new: 6, text: 7 })[MODE] * 90 + process.pid % 90;
const x = spawn('Xvfb', [':' + D, '-screen', '0', '1280x800x24'], { stdio: 'ignore' }); await sleep(600);
// Links must reach the system browser: a stand-in one, which only writes the address down.
fs.mkdirSync(HOME + '/bin'); for (const b of ['xdg-open', 'gio', 'kde-open', 'kde-open5', 'firefox']) fs.writeFileSync(`${HOME}/bin/${b}`, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done >> "${HOME}/opened.txt"\n`, { mode: 0o755 });
const c = spawn(REPO + '/node_modules/electron/dist/electron', [REPO, '--ozone-platform=x11', '--remote-debugging-port=' + PORT],
  { env: { ...process.env, PATH: HOME + '/bin:' + process.env.PATH, HOME, XDG_CONFIG_HOME: HOME + '/.config', DISPLAY: ':' + D, WAYLAND_DISPLAY: '', AMELIE_TEST: '1' }, detached: true, stdio: 'ignore' });
const end = (k) => { try { process.kill(-c.pid, 'SIGKILL'); } catch {} x.kill(); fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); process.exit(k); };
setTimeout(() => { console.log('TIMEOUT'); end(2); }, 170000);
let t; while (!t) { await sleep(250); try { t = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(p => /index\.html/.test(p.url)); } catch {} }
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r); let id = 0; const w = new Map();
ws.onmessage = m => { const d = JSON.parse(m.data); w.get(d.id)?.(d); };
const ev = (e) => { const i = ++id; const p = new Promise(r => w.set(i, r)); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: e, awaitPromise: true, returnByValue: true } }));
  return p.then(d => d.result?.exceptionDetails ? 'ERR ' + d.result.exceptionDetails.exception?.description?.slice(0, 200) : d.result?.result?.value); };
await sleep(3000);


const errs = []; ws.addEventListener('message', m => { const d = JSON.parse(m.data); if (d.method === 'Runtime.exceptionThrown') errs.push(d.params.exceptionDetails.exception?.description?.slice(0, 200)); });
const cmd = (method, params = {}) => new Promise(r => { const i = ++id; w.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await cmd('Runtime.enable');
const tab = (p) => ev(`switchTab(tabs.findIndex(t=>t.path===${JSON.stringify(p)}))`);
const until = async (e, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(e)) return Date.now() - t0; await sleep(8); } return -1; };
const key = async (k, mod = 0, code = 0) => { for (const type of ['rawKeyDown', 'keyUp']) await cmd('Input.dispatchKeyEvent', { type, key: k, code: k.length === 1 ? 'Key' + k.toUpperCase() : k, modifiers: mod, windowsVirtualKeyCode: code || k.toUpperCase().charCodeAt(0) }); };
const type = async (s) => { for (const ch of s) await cmd('Input.dispatchKeyEvent', { type: 'char', text: ch }); };
const end_ = async () => { await ev(`document.querySelector('.cm-content').focus()`); await key('End', 2, 35); };
// A real click on tab k, down the same input queue as the keys: nothing overtakes anything.
const click = async (k) => { const r = await ev(`(()=>{const e=[...document.querySelectorAll('#tab-list > *')][tabs.findIndex(t=>t.path==='t${k}.md')];e.scrollIntoView();const r=e.getBoundingClientRect();return {x:r.left+20,y:r.top+r.height/2}})()`); for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, ...r, button: 'left', clickCount: 1 }); };
const body = (p) => fs.readFileSync(path.join(N, p), 'utf8').replace(/^---\n[\s\S]*?\n---\n\n?/, '');
const open = (p) => ev(`openTab({type:'note',path:${JSON.stringify(p)},name:${JSON.stringify(p.replace(/\.md$/, '').split('/').pop())}})`);
if (MODE === 'type') {
  for (let k = 0; k < 6; k++) { await open(`t${k}.md`); await sleep(150); }
  const want = Array(6).fill('');
  for (let i = 0; i < 240; i++) {                   // type as soon as the note is there, leave at once
    const k = (i * 5 + (i / 6 | 0)) % 6; await tab(`t${k}.md`);
    if (await until(`getActiveTab().path==='t${k}.md'&&editor.value.startsWith('head-t${k}')`) < 0) { check('note ' + k + ' shown', false, i); break; }
    await end_(); const s = `[${k}.${i}]`; await type(s); want[k] += s;
  }
  await ev(`saveCurrentNote()`); await sleep(1200);
  for (let k = 0; k < 6; k++) { const got = body(`t${k}.md`).replace(/\s/g, ''); check(`t${k}: every key typed, in its own note`, got === `head-t${k}` + want[k], got.slice(0, 300)); }
  for (let i = 0; i < 200; i++) { const k = (i * 7 + (i / 6 | 0)) % 6; await click(k); await sleep(i % 3 * 6); await type('ABCDEF'[k].repeat(3)); }   // blind: keys may be refused, never misplaced
  await sleep(1500); await ev(`saveCurrentNote()`); await sleep(1000);
  for (let k = 0; k < 6; k++) { const b = body(`t${k}.md`); check(`t${k}: still its own text after blind switching`, b.replace(/[A-F\s]/g, '') === `head-t${k}` + want[k] && !Array.from({ length: 6 }, (_, j) => j).some(j => j !== k && b.includes('ABCDEF'[j])), b.replace(/\[[\d.]+\]/g, '').slice(0, 300)); }
}
if (MODE === 'fields') {
  const disk = () => fs.readdirSync(N).filter(f => /\.md$/.test(f)).sort().map(f => f + body(f)).join('|'); await open('t0.md'); await sleep(400); const before = disk();
  let bad = 0; const V_ = { files: 'section-notes', recent: 'section-recent', bookmarks: 'section-bookmarks', tags: 'section-tags', notifications: 'section-notifications' }, ks = Object.keys(V_);
  for (let i = 0; i < 150; i++) { const v = ks[(i * 3 + 1) % 5]; await ev(`switchSidebarView('${v}')`); const s = await ev(`Object.values(${JSON.stringify(V_)}).filter(i=>getComputedStyle(document.getElementById(i)).display!=='none').join()`); if (s !== V_[v]) bad++; }
  check('150 fast view changes, the right list each time', !bad, bad); await ev(`switchSidebarView('files')`);
  const nasty = ['a', ' ', '%', '\\', '"\'<img src=x onerror=window.__pwn=1>', '../../../etc/passwd', '(.*)+$[', '\u{1F600}\u200D', 'ж中हिน', 'x'.repeat(5000), '\u0000\u202E'];
  for (const s of nasty) { await ev(`document.getElementById('search-input').focus();document.getElementById('search-input').select()`); await cmd('Input.insertText', { text: s }); await sleep(120); }
  await ev(`(()=>{const e=document.getElementById('search-input');e.value='';e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const n = await ev(`(async()=>{await openSettings();let n=0;for(const e of document.querySelectorAll('#settings-modal input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=file]):not([readonly]):not([disabled])')){for(const s of ${JSON.stringify(nasty)}){const o=e.value;try{e.value=s;e.dispatchEvent(new Event('input',{bubbles:true}))}catch(_){}e.value=o;e.dispatchEvent(new Event('input',{bubbles:true}))}n++}document.getElementById('settings-modal').style.display='none';return n})()`);
  check('settings fields take hostile text', n > 20, n); console.log('fields in Settings:', n);
  for (const s of ['(.*)+$[', 'head', '\\', 'x'.repeat(5000)]) { await ev(`(()=>{const e=document.getElementById('note-search-input');e.value=${JSON.stringify(s)};e.dispatchEvent(new Event('input',{bubbles:true}))})()`); await sleep(80); }
  await ev(`(()=>{const e=document.getElementById('note-search-input');e.value='';e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const th = await ev(`Object.keys(THEMES).map(k=>{applyTheme(k);return getComputedStyle(document.body).color}).length`), fo = await ev(`Object.keys(FONTS).filter(k=>{const p=loadAppearance();p.editorFont=k;applyAppearance(p);return getComputedStyle(document.querySelector('.cm-content')).fontFamily.replace(/["'\\s]/g,'')!==FONTS[k].replace(/["'\\s]/g,'')}).join()`);
  console.log('themes:', th); check('every font reaches the note', fo === '', fo);
  check('nothing ran', !(await ev('!!window.__pwn'))); await sleep(500); check('no note changed', disk() === before);
}
if (MODE === 'undo') {
  await open('t0.md'); await sleep(500); await end_(); const o = await ev('editor.value'); const s = 'The quick brown fox, àèì 123. '.repeat(50); const t0 = Date.now(); await type(s); console.log('1500 keys', Date.now() - t0, 'ms');
  check('1500 keys, none lost or swapped', (await ev('editor.value')).trimEnd() === (o.trimEnd() + '\n' + s).trimEnd() || (await ev('editor.value')).includes(s.trimEnd()), (await ev('editor.value')).slice(0, 200));
  for (let i = 0; i < 400 && (await ev('editor.value')) !== o; i++) await key('z', 2, 90); check('Ctrl+Z back to the start', (await ev('editor.value')) === o, (await ev('editor.value')).slice(0, 200));
  for (let i = 0; i < 400 && !(await ev('editor.value')).includes(s.trimEnd()); i++) await key('y', 2, 89); check('Ctrl+Y all of it again', (await ev('editor.value')).includes(s.trimEnd()));
  for (let i = 0; i < 400 && (await ev('editor.value')) !== o; i++) await key('z', 2, 90);
  const big = ('row ж 中 | tab\t <b>x</b> `c`\n').repeat(40000); const t1 = Date.now(); await end_();
  await ev(`(()=>{const d=new DataTransfer();d.setData('text/plain',${JSON.stringify(big)});document.querySelector('.cm-content').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))})()`); console.log('paste', (big.length / 1e6).toFixed(1), 'M chars', Date.now() - t1, 'ms');
  check('big paste is exact', (await ev('editor.value')).includes(big.trimEnd())); await ev('saveCurrentNote()'); await sleep(1500); check('and exact on disk', body('t0.md').includes(big.trimEnd()));
  await key('z', 2, 90); check('one Ctrl+Z takes it away', (await ev('editor.value')) === o, (await ev('editor.value')).length); await ev('saveCurrentNote()'); await sleep(800);
  await open('t1.md'); await sleep(400); await ev(`document.querySelector('.cm-content').focus()`); for (let i = 0; i < 5; i++) await key('z', 2, 90); check('Ctrl+Z in another note does not bring the first one', (await ev('editor.value')).startsWith('head-t1'), (await ev('editor.value')).slice(0, 80));
}
if (MODE === 'load') {
  const st = (a) => { a.sort((x, y) => x - y); return `median ${a[a.length >> 1]} ms, slowest ${a.at(-1)} ms`; };
  const nn = await ev(`flattenTree(state.notes).filter(n=>n.type!=='folder').length`); check('3012 notes listed', nn === 3012, nn);
  let t0 = Date.now(); await ev('loadTree()'); console.log('tree reload', Date.now() - t0, 'ms');
  t0 = Date.now(); await ev(`(()=>{const e=document.getElementById('search-input');e.focus();e.value='needleword';e.dispatchEvent(new Event('input',{bubbles:true}))})()`); const f = await until(`[...document.querySelectorAll('#search-results .sr-item')].some(e=>/n77-7/.test(e.textContent))`, 8000); console.log('search in 3012 notes', f, 'ms'); check('search finds the word', f >= 0);
  await ev(`(()=>{const e=document.getElementById('search-input');e.value='';e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  t0 = Date.now(); await ev(`renderTagsView()`); console.log('tags of 3012 notes', Date.now() - t0, 'ms');
  for (let i = 0; i < 60; i++) await open(`f${i}/n${i}-3.md`); for (let b = 0; b < 12; b++) await open(`big${b}.md`); await sleep(500); console.log('open tabs', await ev('tabs.length'), '| big note', Math.round(fs.statSync(N + '/big0.md').size / 1024), 'KB');
  await cmd('HeapProfiler.enable'); const heap = async () => { await cmd('HeapProfiler.collectGarbage'); return (await cmd('Runtime.getHeapUsage')); };
  const go = async (p, h) => { const t = Date.now(); await tab(p); const r = await until(`getActiveTab().path===${JSON.stringify(p)}&&editor.value.includes(${JSON.stringify(h)})`, 8000); return r < 0 ? -1 : Date.now() - t; };
  // Whole app, as the system sees it: PSS (shared pages split) and CPU of every process in the group.
  const pids = () => fs.readdirSync('/proc').filter(p => /^\d+$/.test(p)).filter(p => { try { return fs.readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1].split(' ')[2] === String(c.pid); } catch { return false; } });
  const pss = () => Math.round(pids().reduce((n, p) => { try { return n + +/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${p}/smaps_rollup`, 'utf8'))[1]; } catch { return n; } }, 0) / 1000);
  const ticks = () => pids().reduce((n, p) => { try { const f = fs.readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1].split(' '); return n + +f[11] + +f[12]; } catch { return n; } }, 0);
  const idle = async (s) => { await sleep(6000); const a = ticks(); await sleep(s * 1000); return +((ticks() - a) / s).toFixed(1); };   // 100 ticks/s: percent of one core
  const dom = async () => { const r = (await cmd('Memory.getDOMCounters')); const d = r.nodes === undefined ? r.result : r; return d; };
  const small = [], bigs = []; let miss = 0; const round = async (n) => { for (let i = 0; i < n; i++) { const a = await go(`f${i % 60}/n${i % 60}-3.md`, `note ${i % 60} 3 `); a < 0 ? miss++ : small.push(a); if (i % 5 === 0) { const b = await go(`big${i / 5 % 12}.md`, `# big${i / 5 % 12}\n`); b < 0 ? miss++ : bigs.push(b); } } };
  const extra = async () => { for (const v of ['tags', 'recent', 'bookmarks', 'notifications', 'files']) await ev(`switchSidebarView('${v}')`); await ev(`openSettings()`); await ev(`document.getElementById('settings-modal').style.display='none'`); await ev(`setViewMode('preview')`); await sleep(60); await ev(`setViewMode('edit')`); };
  const snap = async () => { const h = await heap(), d = await dom(); return { heap: h, nodes: d.nodes, listeners: d.jsEventListeners, pss: pss() }; };
  const lap = async (n) => { await round(n); for (let i = 0; i < 6; i++) await extra(); return snap(); };
  const s = []; for (let l = 0; l < 6; l++) s.push(await lap(60)); const h1 = s[1].heap, h2 = s[3].heap, h3 = s[5].heap;
  await ev(`document.activeElement.blur();setViewMode('preview')`); const cpu = [await idle(8), await idle(8)]; console.log('idle CPU, reading view:', cpu.join(' '), '% of one core'); check('at rest it uses no CPU to speak of', Math.min(...cpu) < 3, cpu); await ev(`setViewMode('edit')`);
  const nodes = s.map(x => x.nodes), lis = s.map(x => x.listeners); const mb = (h) => Math.round((h.usedSize ?? h.result?.usedSize) / 1e6); console.log('small notes:', st(small)); console.log('big notes:', st(bigs)); console.log('JS heap MB per lap:', s.map(x => mb(x.heap)).join(' ')); console.log('DOM nodes per lap:', nodes.join(' ')); console.log('listeners per lap:', lis.join(' ')); console.log('whole app MB (PSS) per lap:', s.map(x => x.pss).join(' '));
  check('DOM nodes do not pile up', nodes[5] < nodes[2] * 1.15 + 500, nodes); check('listeners do not pile up', lis[5] < lis[2] * 1.15 + 200, lis);
  check('432 switches, right text every time', !miss, miss); check('memory does not grow with use', mb(h3) - mb(h2) < 25, [mb(h1), mb(h2), mb(h3)]);
  check('files on disk untouched', body('f3/n3-3.md').startsWith('note 3 3 #tag3') && body('big3.md').startsWith('# big3'));
}
const mouse = (type, x, y, o = {}) => cmd('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...o });
const press = async (x, y, o) => { await mouse('mousePressed', x, y, o); await mouse('mouseReleased', x, y, o); };
const at = (sel) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const r=e.getBoundingClientRect();return r.width?{x:r.left+r.width/2,y:r.top+r.height/2,l:r.left,t:r.top,w:r.width,h:r.height}:null})()`);
const tap = async (sel) => { const r = await at(sel); if (r) await press(r.x, r.y); return !!r; };
if (MODE === 'pdf') {
  const P = HOME + '/vault/attachments/pdf/', sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(P + f + '.pdf')).digest('hex'), all = ['small', 'other', 'big', 'cut', 'noise', 'empty'], h0 = Object.fromEntries(all.map(f => [f, sha(f)]));
  const { PDFDocument } = createRequire(import.meta.url)(REPO + '/node_modules/pdf-lib'); const pages = async (f) => (await PDFDocument.load(fs.readFileSync(P + f + '.pdf'))).getPageCount();
  const nodes = await ev(`JSON.stringify(flattenTree(state.notes).filter(n=>n.type==='pdf').map(n=>n.name))`); console.log('PDFs listed', nodes);
  const op = (f) => ev(`openPdfFile(flattenTree(state.notes).find(n=>n.type==='pdf'&&n.name.startsWith('${f}')))`);
  const shown = (f) => until(`(_pdfAttName||'').includes('${f}')&&!!document.querySelector('#pdf-embed canvas')&&document.querySelector('#pdf-embed .textLayer')?.textContent.includes('${f} page')`, 20000);
  await op('small'); check('small PDF opens', await shown('small') >= 0);
  const pss = () => { let n = 0; for (const q of fs.readdirSync('/proc').filter(x => /^\d+$/.test(x))) try { if (fs.readFileSync(`/proc/${q}/stat`, 'utf8').split(') ')[1].split(' ')[2] === String(c.pid)) n += +/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${q}/smaps_rollup`, 'utf8'))[1]; } catch {} return Math.round(n / 1000); };
  const m0 = pss(); let t0 = Date.now(); await op('big'); const tb = await shown('big'); console.log('800 pages, 60 MB: first page in', Date.now() - t0, 'ms'); check('big PDF opens', tb >= 0);
  let most = 0; for (let i = 0; i < 40; i++) { await ev(`(()=>{const e=document.getElementById('pdf-embed');e.scrollTop=e.scrollHeight*${(i * 37 % 100) / 100}})()`); await sleep(60); most = Math.max(most, await ev(`document.querySelectorAll('#pdf-embed canvas').length`)); }
  console.log('40 jumps: most pages drawn at once', most); check('it draws only the pages near the screen', most < 40, most);
  await ev(`document.getElementById('pdf-embed').scrollTop=0`); for (let i = 0; i < 6; i++) await tap(i < 3 ? '#pdf-zoom-in' : '#pdf-zoom-out'); check('still there after zooming', await shown('big') >= 0);
  for (let i = 0; i < 24; i++) { await op(['small', 'other', 'big'][i % 3]); await sleep(i % 4 * 25); } await op('other'); check('24 fast changes: the right PDF at the end', await shown('other') >= 0);
  check('looking changes no file', all.every(f => sha(f) === h0[f]));
  const stroke = async (tool, dy) => { await tap('#pdf-tool-' + tool); await sleep(80); const r = await at('#pdf-embed canvas'); const x = r.l + 80, y = r.t + dy; await mouse('mousePressed', x, y); for (let i = 1; i <= 8; i++) await mouse('mouseMoved', x + i * 25, y + i * 5); await mouse('mouseReleased', x + 200, y + 40); await tap('#pdf-tool-' + tool); };
  await op('small'); await shown('small'); await sleep(300); await stroke('pen', 100); check('a pen stroke is there', (await ev('_pdfAnnots.length')) === 1, await ev('_pdfAnnots.length')); await tap('#pdf-undo'); check('Undo takes it away', (await ev('_pdfAnnots.length')) === 0 && !(await ev('_pdfDirty')));
  await stroke('pen', 60); await stroke('hl', 120); await stroke('redact', 200); await tap('#pdf-tool-text'); { const r = await at('#pdf-embed canvas'); await press(r.l + 100, r.t + 330); await sleep(200); await cmd('Input.insertText', { text: 'Firma è €' }); await tap('#pdf-tool-text'); await sleep(200); }
  check('pen, highlighter, box, text: four edits', (await ev('_pdfAnnots.map(a=>a.type).join()')) === 'pen,highlight,redact,text', await ev('_pdfAnnots.map(a=>a.type).join()'));
  await op('other'); await shown('other'); check('left without saving: no file touched', all.every(f => sha(f) === h0[f])); await op('small'); await shown('small'); check('and the unsaved edits are not shown', (await ev('_pdfAnnots.length')) === 0);
  await sleep(300); await stroke('redact', 200); await stroke('pen', 60); await tap('#pdf-save'); await until(`!_pdfDirty&&!_pdfAnnots.length`, 10000); await sleep(800);
  check('Save writes it', sha('small') !== h0.small); check('the saved PDF is valid, same pages', (await pages('small')) === 3); await shown('small'); await sleep(500);
  check('the black box is in the page', await ev(`(()=>{const c=document.querySelector('#pdf-embed canvas'),k=c.width/c.getBoundingClientRect().width;const d=c.getContext('2d').getImageData(180*k,220*k,1,1).data;return d[0]<20&&d[1]<20&&d[2]<20&&d[3]>200})()`)); check('only that file changed', all.filter(f => sha(f) !== h0[f]).join() === 'small');
  t0 = Date.now(); await op('big'); await shown('big'); await sleep(400); await stroke('pen', 100); await tap('#pdf-save'); const sv = await until(`!_pdfDirty&&!_pdfAnnots.length`, 30000); console.log('edit saved in the 60 MB PDF in', sv, 'ms'); await sleep(1500); check('big PDF saved and whole', sv >= 0 && sha('big') !== h0.big && (await pages('big')) === 800);
  for (const f of ['cut', 'noise', 'empty']) { await op(f); await sleep(900); } const msg = await ev(`document.getElementById('pdf-embed').innerText.slice(0,120)`); check('broken PDFs: a message, no crash', msg.length > 3 && (await ev('1+1')) === 2, msg); console.log('message:', msg); check('broken files left alone', ['cut', 'noise', 'empty'].every(f => sha(f) === h0[f]));
  const workers = async () => (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter(x => x.type === 'worker').length;
  const mem = []; for (let i = 0; i < 8; i++) { await op('big'); await shown('big'); await op('other'); await shown('other'); await cmd('HeapProfiler.collectGarbage'); await sleep(500); mem.push(pss()); } console.log('whole app MB, before', m0, '| big PDF opened and left 8 times:', mem.join(' ')); check('big PDFs give the memory back', mem[7] < mem[2] * 1.2 + 40, mem); await sleep(500); const wk = await workers(); check('PDF engines do not pile up (pdf.js uses up to two for the open one)', wk <= 2, wk);
}
if (MODE === 'clicks') {
  const rich = '# Title\n\nplain **bold** *it* ~~no~~ [[t1]] #tag\n\n| a | b |\n|---|---|\n| one | two |\n| three | four |\n\n```js\nconst x = 1;\n\tif (x) y();\n```\n\n> quote\n\n- item\n  - sub\n\n1. first\n\n---\n\nend `code` 中文 и\n';
  await ev(`inkwell.writeNote('rich.md',${JSON.stringify(rich)})`); await ev('loadTree()'); await open('rich.md'); await sleep(600); const list0 = fs.readdirSync(N).sort().join(), o = body('rich.md');
  let seed = 7; const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n; const home = async () => { if ((await ev('getActiveTab()?.path')) !== 'rich.md') { await open('rich.md'); await sleep(150); } };
  for (const mode of ['edit', 'preview']) { await ev(`setViewMode('${mode}')`); await sleep(200); const r = await at(mode === 'edit' ? '.cm-content' : '#preview-content') || await at('#editor-container'); const H = Math.min(r.h, 780 - r.t);
    for (let i = 0; i < 300; i++) { await home(); const x = r.l + 2 + rnd(Math.floor(r.w - 4)), y = r.t + 2 + rnd(Math.floor(H - 4)), n = 1 + rnd(3); for (let k = 1; k <= n; k++) await press(x, y, { clickCount: k }); if (i % 10 === 0) await key('Escape', 0, 27); }
    await ev(`document.activeElement.blur()`); await sleep(1200); check(`300 random clicks, ${mode}: note untouched`, body('rich.md') === o, body('rich.md').slice(0, 400)); }
  await ev(`setViewMode('edit')`); for (let i = 0; i < 80; i++) { await home(); const r = await at('.cm-content'); await press(r.l + rnd(Math.floor(r.w)), r.t + rnd(Math.floor(Math.min(r.h, 780 - r.t))), { button: 'right', buttons: 2 }); await sleep(10); await key('Escape', 0, 27); await ev(`document.body.click()`); }
  check('80 right clicks and Esc: note untouched', body('rich.md') === o); check('no note made or lost', fs.readdirSync(N).sort().join() === list0, fs.readdirSync(N).join());
}
if (MODE === 'new') {
  const pastes = { tabs: '\tif x:\n\t\treturn  \n', html: '<b onclick="a()">x</b>\n&amp; <script>1</script>', mixed: 'ж 中 हिन्दी 😀\u200D', table: '| a | b |\n|---|---|\n| 1 | 2 |', pw: 'P@ss*_1~`x`$(rm)\\n%s', blank: 'a\n\n\n   \nb', long: 'y'.repeat(200000), list: '- [ ] a\n1. b\n# c\n> d', url: 'https://a.b/c?d=e&f=[g](h)' };
  for (const [k, v] of Object.entries(pastes)) { const a = 'before\n\n```\nx\n', z = '\n```\n\nafter\n'; await ev(`inkwell.writeNote('p-${k}.md',${JSON.stringify(a + 'Q' + z)})`); await ev('loadTree()'); await open(`p-${k}.md`); await until(`editor.value.includes('Q')`); await sleep(120);
    await ev(`(()=>{const p=editor.value.indexOf('Q');editor.focus();editor.setSelectionRange(p,p+1);const d=new DataTransfer();d.setData('text/plain',${JSON.stringify(v)});d.setData('text/html','<p>WRONG</p>');document.querySelector('.cm-content').dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))})()`); await sleep(120); await ev('saveCurrentNote()'); await sleep(150); const got = body(`p-${k}.md`); check(`pasted in a code block, exact: ${k}`, got.trimEnd() === (a + v + z).trimEnd(), got.slice(0, 200)); }
  const n0 = fs.readdirSync(N).length; for (let i = 0; i < 25; i++) { await tap('#btn-new-note'); await sleep(i % 3 * 40); } await sleep(1500); await key('Escape', 0, 27); const names = fs.readdirSync(N); console.log('25 clicks on New note:', names.length - n0, 'notes'); check('New note pressed 25 times: never more, all with a name', names.length - n0 > 0 && names.length - n0 <= 25 && names.every(x => x === '.amelie-order.json' || !/^\./.test(x)), names.join());
  const keep = body('p-tabs.md'); for (let i = 0; i < 20; i++) { for (const b of ['#btn-canvas', '#btn-new-todo', '#btn-new-note', '#btn-new-folder']) { await tap(b); await sleep(20); } await key('Escape', 0, 27); } await sleep(2500); check('80 fast clicks on Draw, ToDo, New note, New folder: older notes intact', body('p-tabs.md') === keep && Array.from({ length: 6 }, (_, k) => body(`t${k}.md`).startsWith('head-t' + k)).every(Boolean)); check('app answers', (await ev('1+1')) === 2);
  await ev('loadTree()'); await open('t2.md'); check('and opens a note', await until(`editor.value.startsWith('head-t2')`) >= 0);
}
if (MODE === 'text') {
  const paste = async (t) => { await ev(`navigator.clipboard.writeText(${JSON.stringify(t)})`); await cmd('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'v', code: 'KeyV', modifiers: 2, windowsVirtualKeyCode: 86, commands: ['paste'] }); await cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', code: 'KeyV', modifiers: 2, windowsVirtualKeyCode: 86 }); await sleep(120); };
  await cmd('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  const pw = ['P@$$w0rd!#%^&*()', '<b>x</b>&amp;&lt;', '`a``b`', '**x**__y__~~z~~', '[[t1]](t2)![x](y)', '\\n\\t\\\\server\\x', ':smile: (c) -- ... "q" \'q\'', '|a|b\\|c|', '$1 $& $$ ${HOME} $(id)', '#tag @u http://x.y/z?a=1&b=2', '§±£€¥ ñüß ж中न 😀', 'a\u00a0b\u200bc\u202ed\u2011e', ' lead and trail ', '==h== ^s^ ~s~ %%c%%', '- [ ] x', 'fi\ufb01 e\u0301 \u00e9', '{width=1}{{x}}<!--c-->'];
  let pwN = 0; for (const fence of ['```', '```bash', '~~~']) { pwN++;
    const end = fence.slice(0, 3); await ev(`inkwell.writeNote('pw${pwN}.md',${JSON.stringify(`intro\n\n${fence}\n\n${end}\n\nend\n`)})`); await ev('loadTree()'); await open(`pw${pwN}.md`); await until(`editor.value.startsWith('intro')`); await ev(`setViewMode('edit')`); await sleep(200);
    await ev(`(()=>{const p=editor.value.indexOf('\\n',9)+1;editor.focus();editor.setSelectionRange(p,p)})()`); await paste(pw.join('\n')); await ev('saveCurrentNote()'); await sleep(250);
    const want = `intro\n\n${fence}\n${pw.join('\n')}\n${end}\n\nend\n`, got = body(`pw${pwN}.md`); const gl = got.split('\n'), wl = want.split('\n'); check(`${pw.length} odd passwords pasted in ${fence}: same bytes on disk`, got.trimEnd() === want.trimEnd(), wl.map((l, i) => l === gl[i] ? '' : [l, gl[i]]).filter(Boolean).slice(0, 4));
    await open('t1.md'); await sleep(150); await open(`pw${pwN}.md`); await sleep(200); await ev(`setViewMode('preview')`); await sleep(500);
    const see = await ev(`document.querySelector('#preview-content pre code').textContent`); check('  reading mode shows them the same', see.trimEnd() === pw.join('\n').trimEnd(), see.slice(0, 300));
    await ev(`document.querySelector('.code-copy-btn').click()`); await sleep(200); const cp = await ev(`navigator.clipboard.readText()`); check('  the Copy button gives them back the same', cp.trimEnd() === pw.join('\n').trimEnd(), cp.slice(0, 300)); await ev(`setViewMode('edit')`); await sleep(100); check('  looking changed nothing', body(`pw${pwN}.md`) === got);
  }
  const links = { web: ['[w](https://ex.org/a?b=1&c=%20d#e)', 'https://ex.org/a?b=1&c=%20d#e'], paren: ['[p](https://ex.org/x_(y))', 'https://ex.org/x_(y)'], bare: ['https://bare.org/q?x=1', 'https://bare.org/q?x=1'], www: ['[v](www.ex.org/z)', 'https://www.ex.org/z'], mail: ['[m](mailto:a@ex.org)', 'mailto:a@ex.org'], js: ['[j](javascript:alert(1))', null], file: ['[f](file:///etc/passwd)', null], data: ['[d](data:text/html,<b>x</b>)', null] };
  await ev(`inkwell.writeNote('links.md',${JSON.stringify(Object.values(links).map(l => l[0]).join('\n\n') + '\n\n[n](t3.md) and [[t4]]\n')})`); await ev('loadTree()'); await open('links.md'); await sleep(200); await ev(`setViewMode('preview')`); await sleep(500);
  const log = HOME + '/opened.txt', opened = () => { try { return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  const n = await ev(`document.querySelectorAll('#preview-content p').length`); for (let i = 0; i < Object.keys(links).length; i++) { await ev(`document.querySelectorAll('#preview-content p')[${i}]?.querySelector('a')?.click()`); await sleep(400); } await sleep(800); const op = opened();
  for (const [k, [, w]] of Object.entries(links)) if (w) check(`link ${k} reaches the browser as written`, op.includes(w), op); check('javascript:, file:, data: links open nothing', op.length > 0 && !op.some(o => /^(javascript|file|data):|passwd/i.test(o)), op); check('still in the app', /index\.html/.test(await ev('location.href')) && n > 7);
  await ev(`[...document.querySelectorAll('#preview-content a')].find(a=>a.textContent==='n').click()`); check('link to a note opens it', await until(`getActiveTab()?.path==='t3.md'`) >= 0); await open('links.md'); await sleep(400); await ev(`setViewMode('preview')`); await sleep(300); await ev(`[...document.querySelectorAll('#preview-content a, #preview-content .wiki-link')].find(a=>a.textContent.trim()==='t4').click()`); check('[[link]] opens the note', await until(`getActiveTab()?.path==='t4.md'`) >= 0);
  await ev(`setViewMode('edit')`); const over = 'ж'.repeat(5) + 'x'.repeat(395);
  for (const [id, view] of [['search-input', 'files'], ['bookmarks-search-input', 'bookmarks'], ['tags-search-input', 'tags'], ['note-search-input', 'files']]) { await ev(`switchSidebarView('${view}')`); if (id === 'note-search-input') await ev(`document.getElementById('btn-note-search').click()`); await sleep(150); await ev(`(()=>{const e=document.getElementById('${id}');e.value='';e.focus()})()`); await paste(over); const a = await ev(`document.getElementById('${id}').value.length`); await type('zz'); const b = await ev(`document.getElementById('${id}').value.length`); check(`${id}: stops at 254`, a === 254 && b === 254, [a, b]); await ev(`(()=>{const e=document.getElementById('${id}');e.value='';e.dispatchEvent(new Event('input',{bubbles:true}));e.blur()})()`); }
  const all = await ev(`openSettings(),[...document.querySelectorAll('input')].filter(e=>!['checkbox','radio','color','range','file','hidden','submit','button','image','number'].includes(e.type)&&!(e.maxLength>0&&e.maxLength<=254)).map(e=>e.id)`); check('every text field has a limit', all.length === 0, all); await ev(`document.getElementById('settings-modal').style.display='none'`);
  await ev(`switchSidebarView('files')`); await ev(`void renameNote(_findNode('t5.md'))`); await sleep(300); await ev(`document.execCommand('selectAll')`); await type('n'.repeat(90)); const tl = await ev(`document.activeElement.value?.length`); check('renaming in the list stops at 60', tl === 60, tl); await key('Escape', 0, 27); await sleep(200); check('and Esc renames nothing', fs.existsSync(N + '/t5.md'));
}
check('no error in the code', errs.length === 0, errs.slice(0, 3).join(' // '));
let bad = 0; for (const r of results) { console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : '  ' + String(r.d).slice(0, 300)}`); if (!r.pass) bad++; }
console.log(`${results.length - bad}/${results.length} passed`); end(bad ? 1 : 0);
