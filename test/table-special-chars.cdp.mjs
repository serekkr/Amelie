// Passwords in a table, typed in READING mode: every special character must come back
// exactly as typed (serekkr 11/12/2026: "se metto delle password e brutto per me").
//   · each password typed into a cell re-renders identical (markdown/Amelie syntax
//     characters are escaped on write-back, `|` and `\\` included),
//   · copy from the cell gives the exact password,
//   · adding a column/row never splits a cell on an escaped `\\|`, and hits the table
//     clicked — not the first one with the same column count, not a fenced code block.
//
//   run: npm run test:tablespecial     (needs a display; uses xvfb-run when present)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-tblspecial'; const VAULT = `${HOME}/vault`; const PORT = 9431;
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
// A code block that LOOKS like a table comes first (the markdown side must not count it,
// the DOM has no <table> for it), then the password table, then a second table with
// the same number of columns (row/column edits must hit the right one).
fs.writeFileSync(`${VAULT}/notes/pw.md`,
  `---\ncreated: 2026-12-11 10:00\n---\n\n# Credenziali\n\n` +
  '```\n| finto | blocco |\n|---|---|\n| f1 | f2 |\n```\n\n' +
  `| User | Password |\n|---|---|\n| u1 | p1 |\n| u2 | p2 |\n\nin mezzo\n\n` +
  `| Altro | Campo |\n|---|---|\n| k1 | v1 |\n| k2 | v2 |\n`);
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
const ev = x => new Promise(res => { const my = ++id; pending.set(my, m => res(m.result?.result?.value ?? (m.result?.exceptionDetails ? 'EXC: ' + (m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text) : null))); ws.send(JSON.stringify({ id: my, method: 'Runtime.evaluate', params: { expression: x, awaitPromise: true, returnByValue: true } })); setTimeout(() => { if (pending.delete(my)) res(null); }, 20000); });
await sleep(2000);
const results = []; const check = (n, p, d) => { results.push(p); console.log(`${p ? 'ok  ' : 'FAIL'}  ${n}${p ? '' : `\n        ${JSON.stringify(d)}`}`); };


await ev(`(() => { const n = state.notes.find(x => /pw/.test(x.path || x.name || '')); if (n) openTab(n); return 1 })()`);
await sleep(1200);
await ev(`setViewMode('view')`);
await sleep(800);
await ev(`window.focus()`);
await sleep(300);

// Helpers in the page: the visible text of a cell (no ZWSP), and "type" into a cell as
// the user does in reading mode (focus → replace the content → blur = write-back).
await ev(`(() => {
  window.__cellText = c => c.textContent.replace(/\\u200b/g, '');
  window.__tables = () => [...document.querySelectorAll('#preview-content table')];
  window.__cell = (t, r, c) => window.__tables()[t].querySelectorAll('tr')[r].querySelectorAll('th,td')[c];
  window.__type = (t, r, c, txt) => {
    const cell = window.__cell(t, r, c);
    cell.focus();
    const sel = getSelection(); const rg = document.createRange();
    const h = cell.querySelector('.col-resize-handle');
    rg.setStart(cell, 0); rg.setEnd(cell, h ? [...cell.childNodes].indexOf(h) : cell.childNodes.length);
    sel.removeAllRanges(); sel.addRange(rg);
    document.execCommand('insertText', false, txt);
    cell.blur();
  };
  return 1;
})()`);

const SRC_FAKE = await ev(`editor.value.match(/\\\`\\\`\\\`[\\s\\S]*?\\\`\\\`\\\`/)[0]`);
const SRC_T2 = await ev(`editor.value.slice(editor.value.indexOf('| Altro'))`);

// Passwords made of every character a password generator throws at you. None is real.
const PWS = [
  'Ab*cd*ef', '_ab_12', '**Bold**9', 'p\\\\q!', 'back\\\\', 'a|b', 'a\\\\|b', '|lead', 'trail|',
  '<ok>x', '<b>z</b>', '&amp;9', '&#65;', '~x~y', '~~del~~', '==hi==', 'a:sunglasses:b',
  'a`b', '`code`', '[x](y)', '[[nota]]', '![i](j)', 'Q2%+@!^$#', 'x@y.com', 'http://a.b/c_d_e', 'vedi www.x.it/a_b|c qui',
  'p\\q', 'x\\', '\\\\*', '1. x', '# h', '- a', '> q', 'ç€ü日本 ñ', 'a  b', 'VAz%Q2L', 'GnM@s!sx!', 'xM%a2^@',
];
for (const pw of PWS) {
  const r = await ev(`(async () => {
    window.__type(0, 1, 1, ${JSON.stringify(pw)});
    await new Promise(r => setTimeout(r, 60));
    updatePreview();
    await new Promise(r => setTimeout(r, 200));
    return JSON.stringify({ shown: window.__cellText(window.__cell(0, 1, 1)), user: window.__cellText(window.__cell(0, 1, 0)),
      next: window.__cellText(window.__cell(0, 2, 1)), cols: window.__tables()[0].querySelectorAll('tr')[1].querySelectorAll('td').length,
      t2: editor.value.slice(editor.value.indexOf('| Altro')), fake: editor.value.match(/\\\`\\\`\\\`[\\s\\S]*?\\\`\\\`\\\`/)[0] });
  })()`);
  let R; try { R = JSON.parse(r); } catch (_) { R = { raw: r }; }
  check(`cella ← ${JSON.stringify(pw)} si rilegge identica`,
    R.shown === pw && R.user === 'u1' && R.next === 'p2' && R.cols === 2 && R.t2 === SRC_T2 && R.fake === SRC_FAKE, R);
}

// Copy from the cell (context menu Copy reads the selection) gives the exact password.
const PIPE_PW = 'Zz|9*_x\\\\';
const cp = await ev(`(async () => {
  window.__type(0, 1, 1, ${JSON.stringify(PIPE_PW)});
  updatePreview(); await new Promise(r => setTimeout(r, 200));
  const cell = window.__cell(0, 1, 1); const rg = document.createRange(); rg.selectNodeContents(cell);
  getSelection().removeAllRanges(); getSelection().addRange(rg);
  return getSelection().toString().replace(/\\u200b/g, '');
})()`);
check('copia dalla cella = password esatta', cp === PIPE_PW, { cp });

// Column added next to the user column: the password (with | \\ * _) must move intact.
const col = await ev(`(async () => {
  showTableContextMenu({ clientX: 100, clientY: 100 }, window.__cell(0, 1, 0));
  tableEditCol('add-right');
  await new Promise(r => setTimeout(r, 250));
  const row = [...window.__tables()[0].querySelectorAll('tr')[1].querySelectorAll('td')].map(window.__cellText);
  const t2rows = window.__tables()[1].querySelectorAll('tr')[0].querySelectorAll('th').length;
  document.getElementById('btn-undo').click();
  await new Promise(r => setTimeout(r, 250));
  return JSON.stringify({ row, t2cols: t2rows, fake: editor.value.match(/\\\`\\\`\\\`[\\s\\S]*?\\\`\\\`\\\`/)[0] });
})()`);
const C = JSON.parse(col || '{}');
check('aggiungi colonna: la password con | resta intera e al suo posto',
  JSON.stringify(C.row) === JSON.stringify(['u1', '', PIPE_PW]) && C.t2cols === 2 && C.fake === SRC_FAKE, C);

// Row added in the SECOND table (same column count) lands there, not in the first one.
const row = await ev(`(async () => {
  const before = editor.value;
  showTableContextMenu({ clientX: 100, clientY: 100 }, window.__cell(1, 1, 0));
  tableEditRow('add-below');
  await new Promise(r => setTimeout(r, 250));
  const n0 = window.__tables()[0].querySelectorAll('tr').length, n1 = window.__tables()[1].querySelectorAll('tr').length;
  const fakeOk = editor.value.match(/\\\`\\\`\\\`[\\s\\S]*?\\\`\\\`\\\`/)[0];
  document.getElementById('btn-undo').click();
  await new Promise(r => setTimeout(r, 250));
  return JSON.stringify({ n0, n1, fake: fakeOk, undone: editor.value === before });
})()`);
const RW = JSON.parse(row || '{}');
check('aggiungi riga nella 2a tabella: va nella 2a (1a e blocco codice intatti)',
  RW.n0 === 3 && RW.n1 === 4 && RW.fake === SRC_FAKE && RW.undone === true, RW);

const failed = results.filter(r => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {}
process.exit(failed ? 1 : 0);
