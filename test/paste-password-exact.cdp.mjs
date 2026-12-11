// A password pasted with a REAL Ctrl+V (system clipboard) must never be changed
// (serekkr 11/12/2026: "non deve applicare nessuna modifica ai caratteri incollati …
// neanche nelle note, non solo in tabelle").
//   · edit mode, note body and table row: editor AND file on disk byte-identical,
//   · reading-mode table cell: what is shown and what is copied back are the password,
//     also after saving and reopening the note from disk.
//
//   run: npm run test:pastepw     (needs a display; uses xvfb-run when present)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-pastepw'; const VAULT = `${HOME}/vault`; const PORT = 9432;
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch {
  xvfb = false;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    console.log('SKIP: no xvfb-run and no display (dnf install xorg-x11-server-Xvfb)');
    process.exit(0);
  }
}
let child = null; process.on('exit', () => { try { if (child) process.kill(-child.pid, 'SIGKILL'); } catch (_) {} });
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 120000);
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
const NOTE_HEAD = `---\ncreated: 2026-12-11 10:00\n---\n\n# Prova\n\n`;
const NOTE_TBL = `| User | Password |\n|---|---|\n| u1 | p1 |\n`;
fs.writeFileSync(`${VAULT}/notes/pw.md`, NOTE_HEAD + NOTE_TBL + `\nFINE`);
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));
const eargs = ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic'];
child = xvfb
  ? spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', ELECTRON, ...eargs, '--ozone-platform=x11', '--disable-gpu'],
      { cwd: REPO, env: { ...process.env, HOME, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', ELECTRON_RUN_AS_NODE: undefined }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  : spawn(ELECTRON, [...eargs, '--ozone-platform=x11', '--disable-gpu'], { cwd: REPO, env: { ...process.env, HOME, ELECTRON_RUN_AS_NODE: undefined }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
let err = ''; child.stderr.on('data', d => { err += d; });
let target = null;
for (let i = 0; i < 40 && !target; i++) { await sleep(500); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page' && /index\.html/.test(t.url)); } catch (_) {} }
if (!target) { console.error('no app\n' + err.slice(-1200)); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const cdp = (method, params) => new Promise(res => { const my = ++id; pending.set(my, m => res(m)); ws.send(JSON.stringify({ id: my, method, params })); setTimeout(() => { if (pending.delete(my)) res(null); }, 20000); });
const ev = x => new Promise(res => { const my = ++id; pending.set(my, m => res(m.result?.result?.value ?? (m.result?.exceptionDetails ? 'EXC: ' + (m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text) : null))); ws.send(JSON.stringify({ id: my, method: 'Runtime.evaluate', params: { expression: x, awaitPromise: true, returnByValue: true } })); setTimeout(() => { if (pending.delete(my)) res(null); }, 20000); });
await sleep(2000);
const results = []; const check = (n, p, d) => { results.push(p); console.log(`${p ? 'ok  ' : 'FAIL'}  ${n}${p ? '' : `\n        ${JSON.stringify(d)}`}`); };


await ev(`(() => { const n = state.notes.find(x => /pw/.test(x.path || x.name || '')); if (n) openTab(n); return 1 })()`);
await sleep(1200);
await ev(`window.focus()`);
const ctrlV = async () => {
  await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 2, commands: ['paste'] });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 2 });
  await sleep(250);
};
const setClip = async t => ev(`navigator.clipboard.writeText(${JSON.stringify(t)}).then(() => navigator.clipboard.readText())`);
const diskNote = () => fs.readFileSync(`${VAULT}/notes/pw.md`, 'utf8');
const saveNow = async () => { await ev(`saveCurrentNote().then(() => 1)`); await sleep(400); };

// Fake passwords with every awkward character. None is real.
const PWS = [
  'VAz%Q2L+@!^', 'Ab*cd*e_f_', 'p\\q\\', 'a|b|c', '<b>x</b>&amp;', '~~d~~==h==', 'x:sunglasses:y',
  '`tick`', '[l](u)', '[[n]]', '/inizia/con/slash', '  spazi  davanti e dietro  ', "tab\tdentro",
  'ç€ü日本ñ', '#notag', '- lista', '1. num', '> cit', 'http://a.b/c_d', '$HOME;`rm`',
];

// 1) EDIT MODE, in the body of a note: Ctrl+V must insert the bytes as they are,
//    into the editor and into the file on disk.
await ev(`setViewMode('edit')`); await sleep(700);
for (const pw of PWS) {
  const clip = await setClip(pw);
  await ev(`(() => { editor.focus(); const v = editor.value; const p = v.indexOf('FINE'); _cmHandle.setSelection(p, p + 4); return 1; })()`);
  await ctrlV();
  await saveNow();
  const ed = await ev(`editor.value`);
  const disk = diskNote();
  const tail = t => (t || '').slice((t || '').lastIndexOf('\n') + 1);
  check(`modifica, nota: incolla ${JSON.stringify(pw)} → editor e file identici`,
    clip === pw && tail(ed) === pw && tail(disk) === pw && disk.endsWith(ed), { clip, ed: tail(ed), disk: tail(disk) });
  await ev(`(() => { const v = editor.value; const p = v.lastIndexOf('\\n') + 1; _cmHandle.setSelection(p, v.length); _cmHandle.insertAtCursor('FINE'); return 1; })()`);
}

// 2) EDIT MODE, inside a table row in the source: also byte for byte.
const CELL = `(() => { const v = editor.value; const ls = v.indexOf('\\n| u1'); const le = v.indexOf('\\n', ls + 1);
  const line = v.slice(ls + 1, le); const a = line.indexOf('|', 1) + 1; const b = line.lastIndexOf('|');
  return [ls + 1 + a, ls + 1 + b]; })()`;
for (const pw of ['Ab*cd*e_f_', 'p\\q', '<x>&amp;', 'VAz%Q2L+@!^', 'a b']) {
  await setClip(pw);
  await ev(`(() => { editor.focus(); const [a, b] = ${CELL}; _cmHandle.setSelection(a + 1, b - 1); return 1; })()`);
  await ctrlV(); await saveNow();
  const line = diskNote().split('\n').find(l => l.startsWith('| u1')) || '';
  check(`modifica, riga di tabella: incolla ${JSON.stringify(pw)} → file identico`, line.slice(line.indexOf('|', 1) + 2, line.lastIndexOf('|') - 1) === pw, { line });
  await ev(`(() => { const [a, b] = ${CELL}; _cmHandle.setSelection(a, b); _cmHandle.insertAtCursor(' p1 '); return 1; })()`);
}

// 3) READING MODE table cell: Ctrl+V. What you SEE and what you COPY must be the
//    password; after a save + reopen from disk it must still read back the same.
await saveNow();
await ev(`setViewMode('view')`); await sleep(700);
for (const pw of PWS.filter(p => !/\t/.test(p))) {
  await setClip(pw);
  const r = await ev(`(async () => {
    const cell = document.querySelectorAll('#preview-content table tr')[1].querySelectorAll('td')[1];
    cell.focus();
    const h = cell.querySelector('.col-resize-handle');
    const rg = document.createRange(); rg.setStart(cell, 0); rg.setEnd(cell, h ? [...cell.childNodes].indexOf(h) : cell.childNodes.length);
    getSelection().removeAllRanges(); getSelection().addRange(rg);
    return 1;
  })()`);
  await ctrlV();
  const got = await ev(`(async () => {
    document.activeElement.blur();
    await saveCurrentNote();
    // reopen from disk: drop the tab and open the note again
    const p = state.currentPath; closeTab(getActiveTab().id); await new Promise(r => setTimeout(r, 300));
    openTab(state.notes.find(x => x.path === p)); await new Promise(r => setTimeout(r, 900));
    setViewMode('view'); await new Promise(r => setTimeout(r, 500));
    const cell = document.querySelectorAll('#preview-content table tr')[1].querySelectorAll('td')[1];
    const rg = document.createRange(); rg.selectNodeContents(cell);
    getSelection().removeAllRanges(); getSelection().addRange(rg);
    return JSON.stringify({ shown: cell.textContent.replace(/​/g, ''), copied: getSelection().toString().replace(/​/g, '') });
  })()`);
  let G; try { G = JSON.parse(got); } catch (_) { G = { raw: got }; }
  const want = pw.trim().replace(/\s+/g, m => m);   // a cell trims the ends (markdown does)
  check(`lettura, cella: incolla ${JSON.stringify(pw)} → visto e copiato identici dopo riapertura`,
    G.shown === want && G.copied === want, { ...G, shownCp: [...(G.shown||'')].map(c => c.charCodeAt(0).toString(16)).join(' '), nbspOnDisk: /\u00a0/.test(diskNote()), disk: diskNote().split('\n').find(l => l.startsWith('| u1')) });
}

// 4) A password in backticks in the body of a note, read in reading mode: shown and
//    copied exactly, double spaces and all (the advice for passwords outside tables).
const BT = 'Ab*c  d_e\\f|g<h>';
const bt = await ev(`(async () => {
  setViewMode('edit'); await new Promise(r => setTimeout(r, 500));
  const v = editor.value; const p = v.indexOf('FINE'); _cmHandle.setSelection(p, p + 4);
  _cmHandle.insertAtCursor('pw: \`' + ${JSON.stringify(BT)} + '\` fine');
  setViewMode('view'); await new Promise(r => setTimeout(r, 600));
  const c = [...document.querySelectorAll('#preview-content p code')].pop();
  const rg = document.createRange(); rg.selectNodeContents(c);
  getSelection().removeAllRanges(); getSelection().addRange(rg);
  return JSON.stringify({ shown: c.textContent, copied: getSelection().toString() });
})()`);
const BTR = JSON.parse(bt || '{}');
check('lettura, nota: password tra backtick vista e copiata identica (anche 2 spazi)', BTR.shown === BT && BTR.copied === BT, BTR);

// 5) Inside a ``` code block: Ctrl+V byte-identical in the editor and on disk; still
//    identical after closing and reopening the note and switching reading ↔ edit (the
//    table aligner used to re-pad table-looking lines inside a code block); in reading
//    mode the block shows and copies exactly what was pasted.
const FENCE_PWS = [
  'VAz%Q2L+@!^', 'Ab*c  d_e\\f|g<h>&amp;', '\tcon tab davanti', '    4 spazi davanti', 'fine con spazi   ',
  '| user | pass |\n|---|---|\n| x | y*z |', '`backtick`  ~~x~~ ==y== :sunglasses:', '$(rm -rf /) ; echo "ok" \'q\'',
];
for (const pw of FENCE_PWS) {
  await ev(`(async () => { setViewMode('edit'); await new Promise(r => setTimeout(r, 400));
    const v = editor.value; _cmHandle.setSelection(0, v.length);
    _cmHandle.insertAtCursor('# Prova\\n\\n\`\`\`\\nXX\\n\`\`\`\\n\\nFINE'); return 1; })()`);
  await setClip(pw);
  await ev(`(() => { editor.focus(); const p = editor.value.indexOf('XX'); _cmHandle.setSelection(p, p + 2); return 1; })()`);
  await ctrlV(); await saveNow();
  const want = '```\n' + pw + '\n```';
  const d1 = diskNote();
  const re = await ev(`(async () => {
    const p = state.currentPath; closeTab(getActiveTab().id); await new Promise(r => setTimeout(r, 300));
    openTab(state.notes.find(x => x.path === p)); await new Promise(r => setTimeout(r, 900));
    setViewMode('view'); await new Promise(r => setTimeout(r, 500));
    const c = document.querySelector('#preview-content pre code');
    const rg = document.createRange(); rg.selectNodeContents(c);
    getSelection().removeAllRanges(); getSelection().addRange(rg);
    const out = { shown: c.textContent.replace(/\\n$/, ''), copied: getSelection().toString().replace(/\\n$/, '') };
    setViewMode('edit'); await new Promise(r => setTimeout(r, 500));
    await saveCurrentNote(); await new Promise(r => setTimeout(r, 300));
    return JSON.stringify(out);
  })()`);
  const R = JSON.parse(re || '{}');
  const d2 = diskNote();
  check(`blocco codice: incolla ${JSON.stringify(pw)} → file identico, anche dopo riapertura e lettura↔modifica`,
    d1.includes(want) && d2 === d1, { d1: d1.slice(d1.indexOf('```')), d2: d2.slice(d2.indexOf('```')) });
  check(`blocco codice in lettura: ${JSON.stringify(pw)} visto e copiato identico`, R.shown === pw && R.copied === pw, R);
}

const failed = results.filter(r => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {}
process.exit(failed ? 1 : 0);
