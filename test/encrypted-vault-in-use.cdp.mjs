// Everyday use of an ENCRYPTED vault: write, edit a table cell, rename (also onto a taken
// name), draw, attach, search, restart, wrong and right password — and after each step no
// text of ours may be readable anywhere in the vault.
//
//   run: npm run test:encuse     (needs Xvfb)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-encuse-')), N = path.join(HOME, 'vault/notes');
const sleep = ms => new Promise(r => setTimeout(r, ms)); const results = [];
const check = (name, pass, d = '') => results.push({ name, pass: !!pass, d });
fs.mkdirSync(N, { recursive: true }); fs.mkdirSync(HOME + '/.local/share/amelie', { recursive: true });
fs.writeFileSync(HOME + '/.local/share/amelie/amelie.json', JSON.stringify({ vaultPath: HOME + '/vault', encryption: { enabled: false } }));
const D = 1300 + process.pid % 500, PORT = 9800 + process.pid % 90;
const x = spawn('Xvfb', [':' + D, '-screen', '0', '1280x800x24'], { stdio: 'ignore' }); await sleep(600);
let c, ws, id = 0; const w = new Map();
const end = (k) => { try { process.kill(-c.pid, 'SIGKILL'); } catch {} x.kill(); fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); process.exit(k); };
setTimeout(() => { console.log('TIMEOUT'); end(2); }, 75000);
const start = async () => {
  c = spawn(REPO + '/node_modules/electron/dist/electron', [REPO, '--ozone-platform=x11', '--remote-debugging-port=' + PORT],
    { env: { ...process.env, HOME, XDG_CONFIG_HOME: HOME + '/.config', DISPLAY: ':' + D, WAYLAND_DISPLAY: '', AMELIE_TEST: '1' }, detached: true, stdio: 'ignore' });
  let t; while (!t) { await sleep(250); try { t = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(p => /index\.html/.test(p.url)); } catch {} }
  ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r); ws.onmessage = m => { const d = JSON.parse(m.data); w.get(d.id)?.(d); };
};
const ev = (e) => { const i = ++id; const p = new Promise(r => w.set(i, r)); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: e, awaitPromise: true, returnByValue: true } }));
  return p.then(d => d.result?.exceptionDetails ? 'ERR ' + d.result.exceptionDetails.exception?.description?.slice(0, 200) : d.result?.result?.value); };
await start();
await sleep(3000);

const W = (p, s) => fs.writeFileSync(path.join(N, p), s), R = (p) => fs.readFileSync(path.join(N, p), 'utf8');
const find = `(p)=>{let r;(function w(a){for(const n of a||[]){if(n.path===p)r=n;w(n.children)}})(state.notes);return r}`;
const open = (p, mode) => ev(`(async()=>{await loadTree();setViewMode('${mode}');await openNote((${find})(${JSON.stringify(p)}));setViewMode('${mode}');await new Promise(r=>requestAnimationFrame(()=>setTimeout(r,0)))})()`);

const V = HOME + '/vault', J = JSON.stringify, T = 'SEGRETISSIMO Ελληνικά кириллица 日本語 हिन्दी 👍🏽';
const files = (d = V, o = []) => { for (const f of fs.readdirSync(d)) { const q = path.join(d, f); fs.statSync(q).isDirectory() ? files(q, o) : o.push(q); } return o; };
const leak = () => files().filter(f => { const b = fs.readFileSync(f); return b.includes('SEGRETISSIMO') || b.includes('кириллица'); }).map(f => path.relative(V, f));
const get = (p) => { try { return fs.readFileSync(p); } catch { return Buffer.alloc(0); } };
const read = (p) => ev(`window.inkwell.readNote(${J(p)})`);
fs.mkdirSync(V + '/attachments', { recursive: true }); fs.writeFileSync(V + '/attachments/f.txt', 'SEGRETISSIMO allegato'); fs.writeFileSync(V + '/attachments/i.png', Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('SEGRETISSIMO'.repeat(9000))]));
const png = fs.readFileSync(V + '/attachments/i.png');
W('prima.md', T); W('d.draw', '{"t":"SEGRETISSIMO"}');
const on = await ev(`window.inkwell.vault.enableEncryption('password-prova','aes',false).then(r=>JSON.stringify(r))`);
check('turned on, nothing readable (notes, drawing, attachments)', JSON.parse(on).ok && !leak().length, on + leak());
check('what was there reads back', (await read('prima.md')).trim() === T && (await read('d.draw')).includes('SEGRETISSIMO'), await read('prima.md'));
await ev(`window.inkwell.writeNote('n.md','x')`); await open('n.md', 'edit');
const body = T + '\n\n| a | b |\n| --- | --- |\n| ' + 'y'.repeat(600) + ' | v |\n';
await ev(`(async()=>{editor.value=${J(body)};editor.dispatchEvent(new Event('input',{bubbles:true}));await saveCurrentNote()})()`); await sleep(400);
check('typed in the editor and saved', (await read('n.md')).startsWith(T) && !leak().length, leak() + (await read('n.md')).slice(0, 60));
await open('n.md', 'preview'); await sleep(600);
await ev(`(()=>{const c=document.querySelector('#preview-pane td');c.focus();const r=document.createRange();r.selectNodeContents(c);r.collapse(true);const s=getSelection();s.removeAllRanges();s.addRange(r);document.execCommand('insertText',false,'Z');c.blur()})()`); await sleep(300); await ev('saveCurrentNote()'); await sleep(300);
check('a long table cell edited while reading', /Zy{600}/.test(await read('n.md')) && !leak().length, (await read('n.md')).slice(0, 200));
await ev(`commitRename((${find})('n.md'),'prima')`); check('rename onto a taken name: both kept', (await read('prima.md')).trim() === T && (await read('n.md')).includes('Zy'), fs.readdirSync(N).join());
await ev(`commitRename((${find})('n.md'),'हिन्दी 日本')`); check('rename to a free one: still encrypted, still whole', (await read('हिन्दी 日本.md')).includes('Zy') && fs.existsSync(N + '/हिन्दी 日本.enc') && !leak().length, fs.readdirSync(N).join());
await ev(`window.inkwell.createFolder('dir')`); await ev(`window.inkwell.writeNote('dir/prima.md','ALTRA')`); await ev('loadTree()'); await ev(`moveManyInto(['prima.md'],'dir')`);
check('move onto a taken name: both kept', (await read('prima.md')).trim() === T && (await read('dir/prima.md')).trim() === 'ALTRA');
check('search finds text inside encrypted notes', (await ev(`window.inkwell.searchNotes('кириллица').then(r=>r.length)`)) >= 2, await ev(`window.inkwell.searchNotes('кириллица').then(r=>JSON.stringify(r))`));
const big = ('riga SEGRETISSIMO\n').repeat(60000); await ev(`window.inkwell.writeNote('big.md',${J(big)})`); check('a 1 MB note goes in and comes back identical', (await read('big.md')) === big && !leak().length, String((await read('big.md')).length));
try { process.kill(-c.pid, 'SIGKILL'); } catch {} await sleep(1200);
check('app killed: nothing readable left on disk', !leak().length, leak().join());
await start(); await sleep(3000);
check('restarted: locked, notes not readable', !String(await read('prima.md')).includes('SEGRETISSIMO'), String(await read('prima.md')).slice(0, 80));
const wrong = JSON.parse(await ev(`window.inkwell.vault.unlock('sbagliata').then(r=>JSON.stringify(r))`)); check('wrong password: refused', wrong.ok === false, J(wrong));
const good = JSON.parse(await ev(`window.inkwell.vault.unlock('password-prova').then(r=>JSON.stringify(r))`)); check('right password: everything is back', good.ok && (await read('prima.md')).trim() === T && (await read('big.md')) === big && (await read('d.draw')).includes('SEGRETISSIMO'), J(good));
const off = JSON.parse(await ev(`window.inkwell.vault.disableEncryption('password-prova').then(r=>JSON.stringify(r))`));
check('turned off: notes, drawing and attachments back in clear, byte for byte', off.ok && get(N + '/prima.md').includes(T) && files().some(f => /i\.png$/.test(f) && get(f).equals(png)) && get(N + '/d.draw').includes('SEGRETISSIMO') && !files().some(f => /\.enc$/.test(f)), J(off) + files().filter(f => /\.enc$/.test(f)));
let bad = 0; for (const r of results) { console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : '  ' + r.d.slice(0, 300)}`); if (!r.pass) bad++; }
console.log(`${results.length - bad}/${results.length} passed`); end(bad ? 1 : 0);
