// Four faults found by the load and input tests of 27/12/2026:
//   · typing in a table cell longer than 254 characters cut it to 254 on disk;
//   · Thai and Hindi names lost their vowel signs;
//   · opening a long note took time with the square of its length (1 MB: over 80 s);
//   · turning encryption off deleted the key even when a file had failed to decrypt.
//
//   run: npm run test:longsafe     (needs Xvfb)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-longsafe-')), N = path.join(HOME, 'vault/notes');
const sleep = ms => new Promise(r => setTimeout(r, ms)); const results = [];
const check = (name, pass, d = '') => results.push({ name, pass: !!pass, d });
fs.mkdirSync(N, { recursive: true }); fs.mkdirSync(HOME + '/.local/share/amelie', { recursive: true });
fs.writeFileSync(HOME + '/.local/share/amelie/amelie.json', JSON.stringify({ vaultPath: HOME + '/vault', encryption: { enabled: false } }));
const D = 700 + process.pid % 500, PORT = 9600 + process.pid % 90;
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

const W = (p, s) => fs.writeFileSync(path.join(N, p), s), R = (p) => fs.readFileSync(path.join(N, p), 'utf8');
const find = `(p)=>{let r;(function w(a){for(const n of a||[]){if(n.path===p)r=n;w(n.children)}})(state.notes);return r}`;
const open = (p, mode) => ev(`(async()=>{await loadTree();setViewMode('${mode}');await openNote((${find})(${JSON.stringify(p)}));setViewMode('${mode}');await new Promise(r=>requestAnimationFrame(()=>setTimeout(r,0)))})()`);
// — cell
W('c.md', '| a | b |\n| --- | --- |\n| ' + 'x'.repeat(1000) + ' | v |\n'); await open('c.md', 'preview'); await sleep(600);
await ev(`(()=>{const c=document.querySelector('#preview-pane td');c.focus();const r=document.createRange();r.selectNodeContents(c);r.collapse(true);const s=getSelection();s.removeAllRanges();s.addRange(r);document.execCommand('insertText',false,'Z');c.blur()})()`);
await sleep(300); await ev('saveCurrentNote()'); await sleep(400);
check('a key typed in a 1000-character cell keeps all of it', /\| Zx{1000} \|/.test(R('c.md')), String((R('c.md').match(/x/g) || []).length));
// — names
for (const n of ['บันทึกทดสอบ', 'हिन्दी नोट', 'مُلَاحَظَة', 'Заметка й', 'Σημείωση']) { W('tmp.md', 'q'); await ev('loadTree()'); await ev(`commitRename((${find})('tmp.md'),${JSON.stringify(n)})`); check('name kept as typed: ' + n, fs.existsSync(path.join(N, n + '.md')), fs.readdirSync(N).join()); }
// — long note
let big = ''; for (let i = 0; big.length < 6e5; i++) big += `## S ${i}\n\nTesto **g** a@b.it\n\n- v\n\n| a | b |\n| --- | --- |\n| ${i} | v |\n\n\`\`\`sh\necho ${i}\n\`\`\`\n\n`;
W('big.md', big); for (const m of ['preview', 'edit']) { await open('c.md', m); const q = Date.now(); await open('big.md', m); const ms = Date.now() - q; check(`600 KB opens in ${m} within 12 s (it took over 20)`, ms < 12000, ms + ' ms'); }
check('and a table inside a code block is left alone', await ev(`(()=>{const s='| a | b |\\n| --- | --- |\\n| lungo | v |';editor.value='\`\`\`\\n'+s+'\\n\`\`\`\\n\\n'+s+'\\n';_cmHandle.alignTables();const v=editor.value;return v.startsWith('\`\`\`\\n'+s+'\\n\`\`\`')&&!v.endsWith(s+'\\n')})()`));
await open('c.md', 'preview');
// — encryption
W('s1.md', 'SEGRETO-1'); W('s2.md', 'SEGRETO-2'); const V = HOME + '/vault/';
const on = await ev(`window.inkwell.vault.enableEncryption('password-prova','aes',false).then(r=>JSON.stringify(r))`);
check('encryption on: no note left in clear', JSON.parse(on).ok && !fs.readdirSync(N).some(f => /\.(md|draw)$/.test(f)), on + fs.readdirSync(N));
const f2 = path.join(N, 's2.enc'), good = fs.readFileSync(f2, 'utf8'); fs.writeFileSync(f2, 'AAAA' + good.slice(4));
const off = JSON.parse(await ev(`window.inkwell.vault.disableEncryption('password-prova').then(r=>JSON.stringify(r))`));
check('one file does not decrypt: refused, key kept', off.ok === false && off.code === 'DEC_INCOMPLETE' && fs.existsSync(V + '.amelie-vault.json'), JSON.stringify(off) + fs.readdirSync(V));
check('and the others are encrypted again', !fs.existsSync(N + '/s1.md') && fs.existsSync(N + '/s1.enc'), fs.readdirSync(N).join());
fs.writeFileSync(f2, good); const off2 = JSON.parse(await ev(`window.inkwell.vault.disableEncryption('password-prova').then(r=>JSON.stringify(r))`));
check('the file is whole again: everything comes back in clear', off2.ok && R('s1.md').includes('SEGRETO-1') && R('s2.md').includes('SEGRETO-2') && !fs.existsSync(V + '.amelie-vault.json'), JSON.stringify(off2));
let bad = 0; for (const r of results) { console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : '  ' + r.d.slice(0, 300)}`); if (!r.pass) bad++; }
console.log(`${results.length - bad}/${results.length} passed`); end(bad ? 1 : 0);
