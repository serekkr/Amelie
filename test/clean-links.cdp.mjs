// Settings → Vault → Clean up links, through the real button. No file may ever go.
//   run: npm run test:cleanlinks     (needs Xvfb)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-cleanlinks-')), N = path.join(HOME, 'vault/notes');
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

const V = path.join(HOME, 'vault'), W = (p, s) => { fs.mkdirSync(path.dirname(path.join(V, p)), { recursive: true }); fs.writeFileSync(path.join(V, p), s); };
const R = p => fs.readFileSync(path.join(V, p), 'utf8');
const FM = '---\ncreated: 2026-01-02 03:04\nmodified: 2026-01-02 03:04\n---\n\n';
W('attachments/images/ok.png', 'x'); W('attachments/images/orphan.png', 'x'); W('attachments/pdf/seb.pdf', '%PDF'); W('attachments/pdf/loose.pdf', '%PDF');
W('notes/.amelie-order.json', JSON.stringify({ 'docs-seb': ['attachments/pdf/seb.pdf'] })); fs.mkdirSync(V + '/notes/docs-seb', { recursive: true });
W('notes/a.md', FM + 'one\n![📷](attachments/images/gone.png)\ntwo ![📷](attachments/images/ok.png)  \n```\n![x](attachments/images/gone.png)\n```\n');
W('notes/dir/b.md', 'see [the contract](attachments/pdf/gone.pdf) end'); W('notes/good.md', 'nothing [x](attachments/config.txt)');
const files = () => { const o = []; const go = d => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); fs.statSync(p).isDirectory() ? go(p) : o.push(path.relative(V, p)); } }; go(V + '/attachments'); return o.sort().join(); };
const before = files(), a0 = R('notes/a.md'), b0 = R('notes/dir/b.md'), g0 = R('notes/good.md');
const wait = async (e) => { for (let i = 0; i < 40; i++) { if (await ev(e)) return true; await sleep(100); } return false; };
const shown = `getComputedStyle(document.getElementById('confirm-modal')).display!=='none'`;
const toast = () => ev(`document.getElementById('amelie-toast')?.textContent||''`);
await ev(`(async()=>{await loadTree();await openNote({type:'note',path:'a.md',name:'a'});})()`); await sleep(500);
await ev(`openSettings()`); await sleep(400);
await ev(`document.getElementById('btn-clean-links').click()`); check('it asks first', await wait(shown));
const list = await ev(`document.getElementById('confirm-modal-list').textContent`);
check('the list names note and link', /a\.md/.test(list) && /images\/gone\.png/.test(list) && /dir\/b\.md/.test(list) && /pdf\/gone\.pdf/.test(list) && !/good\.md/.test(list), list);
await ev(`document.getElementById('confirm-modal-cancel').click()`); await sleep(300);
check('Cancel changes nothing', R('notes/a.md') === a0 && R('notes/dir/b.md') === b0);
await ev(`document.getElementById('btn-clean-links').click()`); await wait(shown);
W('notes/late.md', '![x](attachments/images/late.png)');   // found after the list was shown
await ev(`document.getElementById('confirm-modal-ok').click()`); await sleep(1200);
check('the dead picture is gone, code and the rest identical', R('notes/a.md') === a0.replace('![📷](attachments/images/gone.png)\n', ''), JSON.stringify(R('notes/a.md')));
check('a text link keeps its words', R('notes/dir/b.md') === 'see the contract end', R('notes/dir/b.md'));
check('a clean note is not rewritten', R('notes/good.md') === g0); check('only what was listed', /late\.png/.test(R('notes/late.md')));
check('no file deleted, in folders or loose', files() === before, files());
const ed = await ev('editor.value'); check('the open note shows the new text', !/one\n!/.test(ed) && /one\ntwo/.test(ed), JSON.stringify(ed));
await sleep(1500); check('and does not write the old one back', !/one\n!/.test(R('notes/a.md')));
const bk = HOME + '/.config'; const found = []; const go = d => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) go(p); else if (/clean-links/.test(p)) found.push(p); } };
for (const d of [bk, HOME + '/.local']) if (fs.existsSync(d)) go(d);
check('a copy of the notes as they were is kept', found.some(p => fs.readFileSync(p, 'utf8') === a0) && found.length === 2, found.join());
fs.rmSync(V + '/notes/late.md'); await ev(`document.getElementById('amelie-toast').textContent=''`); await ev(`document.getElementById('btn-clean-links').click()`); await sleep(600);
check('nothing left: it says so and does not ask', !(await ev(shown)) && /broken|rott/i.test(await toast()), await toast());
let bad = 0; for (const r of results) { console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : '  ' + String(r.d).slice(0, 300)}`); if (!r.pass) bad++; }
console.log(`${results.length - bad}/${results.length} passed`); end(bad ? 1 : 0);
