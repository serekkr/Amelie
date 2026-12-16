// A tab must never show (or save) ANOTHER note's text.
//
// 16/12/2026: search, click a result, then click a tab that was already open — right
// title, wrong note underneath. Opening a note reads it from disk; a tab clicked before
// the answer came back got that answer put in ITS editor. Same family: a save, the
// typing debounce and a sync refresh that finish after the tab has changed.
//
// Each case fires both actions in one tick, so the read/save is always still pending.
//
//   run: npm run test:tabrace     (needs xvfb-run: dnf install xorg-x11-server-Xvfb)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const PORT = 9387;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch {
  xvfb = false;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no xvfb-run and no display'); process.exit(0); }
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'amelie-tabrace-'));
const HOME = `${ROOT}/home`, VAULT = `${HOME}/vault`;
const head = '---\ncreated: 2026-10-13 09:00\nmodified: 2026-10-13 09:00\n---\n\n';
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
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
const disk = n => fs.readFileSync(`${VAULT}/notes/${n}.md`, 'utf8');
const shown = () => ev(`JSON.stringify({ title: noteTitle.value, tab: getActiveTab().path, text: editor.value, cached: getActiveTab().content })`).then(JSON.parse);
const isNote = (s, n) => s.tab === n + '.md' && s.title === n && s.text.includes('body-of-' + n) && s.cached.includes('body-of-' + n);
// Two tabs, alpha and beta, both loaded; beta on screen.
const reset = async () => {
  await ev(`(async () => { clearTimeout(state.saveTimer); tabs.forEach(t => t.isDirty = false); while (tabs.length) await closeTab(0);
    openTab({ path: 'alpha.md', name: 'alpha' }); await new Promise(r => setTimeout(r, 300));
    openTab({ path: 'beta.md', name: 'beta' }); await new Promise(r => setTimeout(r, 300)); })()`);
};

for (const mode of ['edit', 'preview']) {
  await reset();
  await ev(`setViewMode('${mode}')`);
  await ev(`(() => { searchInput.value = 'body-of-gamma'; searchInput.dispatchEvent(new Event('input')); })()`);
  await sleep(900);
  const hit = await ev(`(() => { const r = document.querySelector('#search-results .sr-item'); if (!r) return 'no result'; r.click(); switchTab(0); return 'clicked'; })()`);
  await sleep(700);
  let s = await shown();
  check(`${mode}: search result, then the tab already open: that tab shows its own note`, hit === 'clicked' && isNote(s, 'alpha'), hit + ' ' + JSON.stringify(s));
  check(`${mode}: ...and so does the rendered page`, !/body-of-gamma/.test(await ev(`previewContent.textContent`)));
  await ev(`switchTab(1)`); await sleep(500);
  s = await shown();
  check(`${mode}: the searched note is in the other tab, whole`, isNote(s, 'gamma'), JSON.stringify(s));
}
await ev(`setViewMode('edit')`);

await reset();
await ev(`(() => { editor.value += 'typed-in-beta'; getActiveTab().isDirty = true; saveCurrentNote(); switchTab(0); })()`);
await sleep(700);
await ev(`switchTab(1)`); await sleep(400);
let s = await shown();
check('a save that ends after the tab changed leaves the saved tab its own text', isNote(s, 'beta') && /typed-in-beta/.test(s.text), JSON.stringify(s));
check('...and the file got it', /typed-in-beta/.test(disk('beta')) && !/body-of-alpha/.test(disk('beta')), disk('beta'));

await reset();
await ev(`(() => { editor.value += 'first '; getActiveTab().isDirty = true; saveCurrentNote(); editor.value += 'second'; getActiveTab().isDirty = true; })()`);
await sleep(500);
check('words typed while a save is running still count as unsaved', (await ev(`String(getActiveTab().isDirty)`)) === 'true');

await reset();
await ev(`(() => { _onCmChange(); switchTab(0); })()`);
await sleep(700);
check('the typing debounce does not copy the next note into the tab you left',
  !(await ev(`tabs[1].content`)).includes('body-of-alpha'), await ev(`tabs[1].content`));

await reset();
fs.writeFileSync(`${VAULT}/notes/beta.md`, head + '# beta\n\nbody-of-beta from-share\n');
await ev(`(() => { refreshOpenNotesFromDisk(['beta.md']); switchTab(0); })()`);
await sleep(700);
s = await shown();
check('a sync refresh that ends after the tab changed stays out of the new tab', isNote(s, 'alpha'), JSON.stringify(s));

// No race needed here: the closed (or deleted) note's text was filed under the tab that
// slid into its place.
for (const how of ['closing', 'deleting']) {
  for (const n of ['delta', 'alpha', 'beta', 'gamma']) fs.writeFileSync(`${VAULT}/notes/${n}.md`, head + `# ${n}\n\nbody-of-${n}\n`);
  await ev(`(async () => { await loadTree(); tabs.forEach(t => t.isDirty = false); while (tabs.length) await closeTab(0);
    for (const n of ['alpha', 'delta', 'beta', 'gamma']) { openTab({ path: n + '.md', name: n }); await new Promise(r => setTimeout(r, 250)); }
    switchTab(0); await new Promise(r => setTimeout(r, 200)); switchTab(1); await new Promise(r => setTimeout(r, 200)); })()`);
  await ev(how === 'closing' ? `closeTab(1)` : `deleteNote(findNote(state.notes, 'delta.md'))`);
  await sleep(900);
  const bad = [];
  for (const n of ['alpha', 'beta', 'gamma']) {
    await ev(`switchTab(tabs.findIndex(t => t.path === '${n}.md'))`); await sleep(250);
    const x = await shown(); if (!isNote(x, n)) bad.push(x);
  }
  check(`${how} the note on screen leaves the other tabs their own text`, !bad.length, JSON.stringify(bad[0]));
}

await reset();
await ev(`(() => { const v = _cmHandle.view; v.dispatch({ changes: { from: v.state.doc.length, insert: 'left-behind' }, userEvent: 'input.type' }); switchTab(0); })()`);
await sleep(900);
check('words typed just before leaving a tab are on disk without going back to it', /left-behind/.test(disk('beta')), disk('beta'));

await reset();
await ev(`(async () => { openTab({ path: 'gamma.md', name: 'gamma' }); await new Promise(r => setTimeout(r, 250));
  await openNote({ path: 'beta.md', name: 'beta' }, { inPlace: true }); await new Promise(r => setTimeout(r, 250));
  const v = _cmHandle.view; v.dispatch({ changes: { from: v.state.doc.length, insert: 'in-the-twin' }, userEvent: 'input.type' });
  await openNote({ path: 'alpha.md', name: 'alpha' }, { inPlace: true }); await new Promise(r => setTimeout(r, 250)); })()`);
await ev(`switchTab(tabs.findIndex(t => t.path === 'beta.md'))`); await sleep(400);
s = await shown();
check('the same note in two tabs: what is saved in one is in the other', isNote(s, 'beta') && /in-the-twin/.test(s.text), JSON.stringify(s));

await reset();
check('the editor takes no typing while a note is still being read', (await ev(`(async () => { const p = openTab({ path: 'gamma.md', name: 'gamma' }); const ro = _cmHandle.view.state.readOnly; await p; return ro + ' ' + _cmHandle.view.state.readOnly; })()`)) === 'true false');

// Searching INSIDE a note (Ctrl+F), then changing tab: by click, by closing, by opening
// another note. alpha holds the word 3 times, beta once, gamma never.
{
  const body = { alpha: 'zeta one\n\nzeta two\n\nzeta three', beta: 'only one zeta', gamma: 'none here' };
  const seed = {};
  for (const n of Object.keys(body)) fs.writeFileSync(`${VAULT}/notes/${n}.md`, seed[n] = head + `# ${n}\n\nbody-of-${n}\n\n${body[n]}\n`);
  const find = w => ev(`(async () => { openNoteSearch(); const i = document.getElementById('note-search-input'); i.value = '${w}'; i.dispatchEvent(new Event('input', { bubbles: true })); await new Promise(r => setTimeout(r, 200)); return document.getElementById('note-search-count').textContent; })()`);
  const bar = () => ev(`JSON.stringify({ open: document.getElementById('note-search-bar').style.display === 'flex', n: noteSearchMatches.length, marks: previewContent.querySelectorAll('mark.note-search-highlight').length, cm: document.querySelectorAll('#cm-mount [class*="search"]').length })`).then(JSON.parse);
  const ways = {
    'clicking the other tab': [`document.querySelectorAll('#tab-list .note-tab')[0].click()`, 'alpha'],
    'closing the tab': [`closeTab(1)`, 'alpha'],
    'opening a note from the tree': [`openNote({ path: 'gamma.md', name: 'gamma' })`, 'gamma'],
    'the next-note arrow': [`navigateNote('next')`, 'delta|gamma'],
  };
  for (const mode of ['edit', 'view']) {
    for (const [how, [js, to]] of Object.entries(ways)) {
      await reset(); await ev(`(setStickyViewMode('${mode}'), setViewMode('${mode}'), 0)`); await sleep(200);
      const count = await find('zeta'); await ev(`(noteSearchStep(1), 0)`);
      await ev(`(${js}, 0)`); await sleep(600);
      const x = await shown(), b = await bar(), name = x.title;
      check(`${mode}: search in the note, then ${how}: right note`, to.split('|').includes(name) && isNote(x, name) && (mode === 'edit' || !/body-of-beta/.test(await ev(`previewContent.textContent`))), count + ' ' + JSON.stringify(x));
      check(`${mode}: ...and the old note's matches are gone`, !b.open && !b.n && !b.marks && !b.cm, JSON.stringify(b));
      const again = await find('zeta');
      check(`${mode}: ...searching again counts in THIS note`, name === 'alpha' ? /3$/.test(again) : !/[1-9]$/.test(again), again);
      await ev(`(closeNoteSearch(), 0)`);
    }
  }
  await ev(`(setStickyViewMode('edit'), setViewMode('edit'), 0)`); await sleep(500);
  check('searching inside a note never changes a file', Object.keys(seed).every(n => disk(n) === seed[n]));
}

check('no file holds another note', ['alpha', 'beta', 'gamma'].every(n => ['alpha', 'beta', 'gamma'].every(o => o === n || !disk(n).includes('body-of-' + o))));

console.log(`\n${results.every(Boolean) ? `all ${results.length}` : `${results.filter(Boolean).length}/${results.length}`} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
