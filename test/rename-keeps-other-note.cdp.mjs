// Renaming or moving onto a name that is already taken must not destroy the other note.
// fs:renameNote used renameSync, which replaces the destination without a word: "beta"
// renamed to "alfa" wiped alfa (found 27/12/2026 while fuzzing the input fields).
// Also: a name that is only dots or ".md" made a hidden file, and the note vanished; and
// a folder dropped on a note row changed place on screen but never moved on disk.
//
//   run: npm run test:renamekeeps     (needs Xvfb)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-renkeep-')), N = path.join(HOME, 'vault/notes');
const sleep = ms => new Promise(r => setTimeout(r, ms)); const results = [];
const check = (name, pass, d = '') => results.push({ name, pass: !!pass, d });
fs.mkdirSync(N, { recursive: true }); fs.mkdirSync(HOME + '/.local/share/amelie', { recursive: true });
fs.writeFileSync(HOME + '/.local/share/amelie/amelie.json', JSON.stringify({ vaultPath: HOME + '/vault', encryption: { enabled: false } }));
const D = 400 + process.pid % 500, PORT = 9500 + process.pid % 90;
const x = spawn('Xvfb', [':' + D, '-screen', '0', '1280x800x24'], { stdio: 'ignore' }); await sleep(600);
const c = spawn(REPO + '/node_modules/electron/dist/electron', [REPO, '--ozone-platform=x11', '--remote-debugging-port=' + PORT],
  { env: { ...process.env, HOME, XDG_CONFIG_HOME: HOME + '/.config', DISPLAY: ':' + D, WAYLAND_DISPLAY: '', AMELIE_TEST: '1' }, detached: true, stdio: 'ignore' });
const end = (k) => { try { process.kill(-c.pid, 'SIGKILL'); } catch {} x.kill(); fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); process.exit(k); };
setTimeout(() => { console.log('TIMEOUT'); end(2); }, 60000);
let t; while (!t) { await sleep(250); try { t = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(p => /index\.html/.test(p.url)); } catch {} }
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r); let id = 0; const w = new Map();
ws.onmessage = m => { const d = JSON.parse(m.data); w.get(d.id)?.(d); };
const ev = (e) => { const i = ++id; const p = new Promise(r => w.set(i, r)); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: e, awaitPromise: true, returnByValue: true } }));
  return p.then(d => d.result?.exceptionDetails ? 'ERR ' + d.result.exceptionDetails.exception?.description?.slice(0, 200) : d.result?.result?.value); };
await sleep(3000);
const reset = async () => { for (const f of fs.readdirSync(N)) fs.rmSync(path.join(N, f), { recursive: true, force: true });
  const W = (p, s) => { fs.mkdirSync(path.dirname(path.join(N, p)), { recursive: true }); fs.writeFileSync(path.join(N, p), s); };
  W('alfa.md', 'ALFA'); W('beta.md', 'BETA'); W('dir/alfa.md', 'DIR-ALFA'); W('dir/sub/s.md', 'S'); W('sub/r.md', 'R'); W('d1.draw', '{"d":1}'); W('d2.draw', '{"d":2}');
  await ev(`(async()=>{const s=document.getElementById('amelie-toast');if(s)s.textContent='';state.openFolders=new Set(['dir']);await loadTree();renderTree();})()`); };
const disk = () => { const o = {}; const go = (d, p) => { for (const f of fs.readdirSync(d)) { if (f === '.amelie-order.json' || f === '.amelie-note-colors.json') continue; const q = path.join(d, f); fs.statSync(q).isDirectory() ? go(q, p + f + '/') : o[p + f] = fs.readFileSync(q, 'utf8'); } }; go(N, ''); return o; };
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
const toast = () => ev(`document.getElementById('amelie-toast')?.textContent||''`);
const rows = () => ev(`JSON.stringify(flattenTree(state.notes).map(n=>n.path).sort())`);
const find = `(p)=>{let r;(function w(a){for(const n of a||[]){if(n.path===p)r=n;w(n.children)}})(state.notes);return r}`;
const rename = (p, n) => ev(`(async()=>{await commitRename((${find})(${JSON.stringify(p)}),${JSON.stringify(n)})})()`);
const drop = (src, dst, where) => ev(`(async()=>{const q=p=>document.querySelector('.tree-note[data-path="'+p+'"],.tree-folder[data-folder="'+p+'"]');const a=q('${src}'),b=q('${dst}');if(!a||!b)return 'riga assente';const dt=new DataTransfer();a.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));const r=b.getBoundingClientRect();b.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt,clientX:r.left+10,clientY:r.top+r.height*${where}}));a.dispatchEvent(new DragEvent('dragend',{bubbles:true}));await new Promise(r=>setTimeout(r,500))})()`);
const refused = async (name, act) => { await reset(); const a = disk(); const r = await act(); await sleep(150); const b = disk(); const m = await toast();
  check(name + ': nothing lost, nothing moved', same(a, b), `${r} ${JSON.stringify(b)}`); check(name + ': the user is told', /✗/.test(m), m);
  check(name + ': the list still matches the disk', (await rows()) === JSON.stringify(Object.keys(b).sort()), await rows()); };
await refused('rename onto another note', () => rename('beta.md', 'alfa'));
await refused('rename a folder onto another', () => rename('sub', 'dir'));
await refused('drag a note into a folder that has that name', () => drop('alfa.md', 'dir', 0.5));
await refused('drag a note out onto a note with that name beside it', () => drop('dir/alfa.md', 'beta.md', 0.2));
await refused('drag a folder into a folder that has that name', () => drop('sub', 'dir', 0.5));
await refused('Move to…', () => ev(`moveManyInto(['alfa.md'],'dir')`));
await reset(); await ev(`renameOnDisk('d1.draw','d2.draw')`); check('drawing onto drawing: both kept', disk()['d1.draw'] === '{"d":1}' && disk()['d2.draw'] === '{"d":2}');
for (const n of ['.md', '...', '   ']) { await reset(); const a = disk(); await rename('beta.md', n); check(`name ${JSON.stringify(n)}: the note keeps its own`, same(a, disk()), JSON.stringify(disk())); }
await reset(); await rename('beta.md', 'gamma'); check('a free name still works', disk()['gamma.md'] === 'BETA' && !disk()['beta.md'], JSON.stringify(disk()));
await reset(); await rename('beta.md', 'Beta'); check('changing only the case still works', disk()['Beta.md'] === 'BETA', JSON.stringify(disk()));
await reset(); const r1 = await drop('beta.md', 'dir', 0.5); check('a free move still works', disk()['dir/beta.md'] === 'BETA' && !disk()['beta.md'], r1 + JSON.stringify(disk()));
await reset(); await ev(`moveManyInto(['alfa.md','beta.md'],'dir')`); check('two moved, one taken: the free one goes, the other stays', disk()['dir/beta.md'] === 'BETA' && disk()['alfa.md'] === 'ALFA' && disk()['dir/alfa.md'] === 'DIR-ALFA', JSON.stringify(disk()));
await reset(); fs.rmSync(N + '/sub', { recursive: true }); await ev('loadTree()'); await ev(`state.openFolders.add('dir');renderTree()`); const r2 = await drop('dir/sub', 'beta.md', 0.2);
check('a folder dropped on a note row really moves on disk', disk()['sub/s.md'] === 'S' && !disk()['dir/sub/s.md'], r2 + JSON.stringify(disk()));
let bad = 0; for (const r of results) { console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : '  ' + r.d.slice(0, 300)}`); if (!r.pass) bad++; }
console.log(`${results.length - bad}/${results.length} passed`); end(bad ? 1 : 0);
