// What you typed is on disk however Amelie closes, and the open tabs come back as they were.
// Each case closes a real app in the instant after the typing. run: npm run test:closekeeps
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { spawn } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function setup(H, notes, atts = []) {
  fs.rmSync(H, { recursive: true, force: true }); fs.mkdirSync(`${H}/vault/notes`, { recursive: true }); fs.mkdirSync(`${H}/vault/attachments`, { recursive: true }); fs.mkdirSync(`${H}/.local/share/amelie`, { recursive: true });
  for (const n of notes) fs.writeFileSync(`${H}/vault/notes/${n}.md`, `# ${n}\n\ntesto\n`);
  fs.writeFileSync(`${H}/vault/notes/tabella.md`, '| A | B |\n| --- | --- |\n| vecchio | due |\n'); for (const [n, b] of atts) fs.writeFileSync(`${H}/vault/attachments/${n}`, b);
  fs.writeFileSync(`${H}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: `${H}/vault`, encryption: { enabled: false } })); fs.writeFileSync(`${H}/.local/share/amelie/settings.json`, JSON.stringify({ language: 'en', sync: { enabled: false } }));
}
async function boot(H, PORT, D) {
  const env = { ...process.env, HOME: H, DISPLAY: `:${D}`, WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11', DBUS_SESSION_BUS_ADDRESS: 'disabled:', AMELIE_TEST: '1' }; delete env.XDG_CONFIG_HOME; delete env.ELECTRON_RUN_AS_NODE;
  const app = spawn(process.env.APP || `${REPO}/node_modules/electron/dist/electron`, [...(process.env.APP ? [] : [REPO]), `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11', '--disable-gpu'], { env, stdio: 'ignore', detached: true });
  process.on('exit', () => { try { process.kill(-app.pid, 'SIGKILL'); } catch {} }); const gone = new Promise((r) => app.on('exit', r));
  let t; for (let i = 0; i < 150 && !t; i++) { await sleep(100); try { t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => /index\.html/.test(x.url)); } catch {} }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; }); let id = 0; const pend = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m.result); };
  const send = (method, params = {}) => Promise.race([new Promise((r) => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); }), sleep(6000)]);
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }); const ev = async (x) => (await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }))?.result?.value;
  for (let i = 0; i < 100; i++) { if (await ev(`!document.documentElement.hasAttribute('data-booting') && flattenTree(state.notes).length > 3 && !!document.querySelector('.cm-content, #empty-state')`)) break; await sleep(100); } await sleep(500);
  const click = async (sel) => { const p = JSON.parse(await ev(`(() => { const e = ${sel}; if (!e) return 'null'; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return JSON.stringify([r.x + Math.min(r.width / 2, 60), r.y + r.height / 2]); })()`) || 'null'); if (!p) return false; for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', clickCount: 1 }); return true; };
  const quit = async (how) => { if (how === 'x') await Promise.race([ev(`document.querySelector('.tb-btn.close').click()`), sleep(300)]); else if (how === 'term') process.kill(app.pid, 'SIGTERM'); else process.kill(-app.pid, 'SIGKILL'); const r = await Promise.race([gone.then(() => true), sleep(8000)]); if (!r) { console.log('non si chiude'); process.kill(-app.pid, 'SIGKILL'); } await sleep(300); };
  return { ev, send, click, quit, app };
}

const ONE = process.argv[2], P0 = +(process.env.PORT || 9860), CASES = ['fondo', 'cella', 'divisa', 'staccata', 'senzapause', 'cifrato', 'schede'];
if (!ONE) {   // every case in its own process, four at a time
  let bad = 0; const todo = CASES.map((c, i) => [c, i]), one = async () => { for (let j; (j = todo.shift());) await new Promise((r) => { let out = ''; const k = spawn(process.execPath, [fileURLToPath(import.meta.url), j[0]], { env: { ...process.env, PORT: P0 + j[1] * 4 } }); k.stdout.on('data', (d) => { out += d; }); k.stderr.on('data', (d) => { out += d; }); k.on('exit', (c) => { process.stdout.write(out); if (c) bad++; r(); }); }); };
  await Promise.all([one(), one(), one(), one()]); console.log(`\n${CASES.length - bad}/${CASES.length} passed`); process.exit(bad ? 1 : 0);
}
const H = `/tmp/amelie-closekeeps-${ONE}-${P0}`, D = 1000 + P0 % 1000, X = spawn('Xvfb', [`:${D}`, '-screen', '0', '1300x850x24'], { stdio: 'ignore' }), end = (ok, name, d) => { console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : '  ' + JSON.stringify(d)}`); X.kill(); fs.rmSync(H, { recursive: true, force: true }); process.exit(ok ? 0 : 1); };
process.on('exit', () => X.kill()); setTimeout(() => end(false, ONE + ': TIMEOUT'), 50000).unref(); await sleep(600);
setup(H, ['uno', 'due', 'tre', 'quattro', 'cinque']); const disk = (n) => { try { return fs.readFileSync(`${H}/vault/notes/${n}.md`, 'utf8'); } catch { return null; } };
let a = await boot(H, P0, D);
const open = async (n, fn = 'openNote') => { await a.ev(`${fn}(flattenTree(state.notes).find((x) => x.path === '${n}.md'))`); await sleep(350); }, line = `[...document.querySelectorAll('#editor-container .cm-line')].find((l) => /testo/.test(l.textContent))`;
const type = async (text) => { await a.ev(`setViewMode('edit')`); await sleep(350); await a.click(line); await a.send('Input.insertText', { text }); };
if (ONE === 'fondo') {
  await open('uno'); await type('PRIMA'); await a.ev(`openTab(flattenTree(state.notes).find((x) => x.path === 'due.md'))`); await sleep(300); await type('SECONDA'); await a.quit('x');
  end(/PRIMA/.test(disk('uno')) && /SECONDA/.test(disk('due')) && !/PRIMA/.test(disk('due')), 'the note on screen and the one just left, each its own text', [disk('uno'), disk('due')]);
} else if (ONE === 'cella') {
  await open('tabella'); await a.ev(`setViewMode('preview')`); await sleep(600); const c = `[...document.querySelectorAll('td')].find((x) => /vecchio/.test(x.textContent) && x.getBoundingClientRect().height)`;
  const hit = await a.click(c); await sleep(300); await a.send('Input.insertText', { text: 'NUOVO' }); const seen = await a.ev(`document.activeElement.textContent`); await a.quit('x'); end(hit && /NUOVO/.test(seen) && /NUOVO/.test(disk('tabella')), 'a table cell still being written', [hit, seen, disk('tabella')]);
} else if (ONE === 'divisa') {
  await open('uno'); await a.ev(`openSplitView('due.md', 'due')`); await sleep(700); await a.ev(`(() => { const e = document.getElementById('markdown-editor-b'); e.value += 'DIVISA'; e.dispatchEvent(new Event('input', { bubbles: true })); })()`); await a.quit('x');
  end(/DIVISA/.test(disk('due')) && !/DIVISA/.test(disk('uno')), 'the second half of a split view', [disk('uno'), disk('due')]);
} else if (ONE === 'staccata') {
  await a.ev(`window.inkwell.openDetached('tre.md', 'tre', '')`); let t; for (let i = 0; i < 50 && !t; i++) { await sleep(150); t = (await (await fetch(`http://127.0.0.1:${P0}/json/list`)).json()).find((x) => /detached\.html/.test(x.url)); }
  await sleep(900); const w = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { w.onopen = r; }); w.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `editorEl.value += 'STACCATA'; editorEl.dispatchEvent(new Event('input')); setTimeout(() => window.close(), 0)` } })); await sleep(700); const d = disk('tre'); await a.quit('x');
  end(/STACCATA/.test(d), 'a note in a window of its own, closed at once', d);
} else if (ONE === 'senzapause') {
  await open('uno'); await type('x'); for (let i = 0; i < 60; i++) { await a.send('Input.insertText', { text: `p${i} ` }); await sleep(220); } await a.quit('kill'); const last = Math.max(-1, ...[...(disk('uno') || '').matchAll(/p(\d+) /g)].map((m) => +m[1]));
  end(last >= 10, `13 s of typing without a pause, then killed: saved up to word ${last} of 59 (nothing, before)`, disk('uno'));
} else if (ONE === 'cifrato') {
  const PASS = 'password-prova', on = await a.ev(`window.inkwell.vault.enableEncryption('${PASS}', 'aes', false).then((r) => !!r.ok)`); await sleep(700); await open('uno'); await type('SEGRETO'); await sleep(100); await a.quit('term');
  const files = fs.readdirSync(`${H}/vault/notes`), clear = files.filter((f) => f.endsWith('.md')).concat(files.filter((f) => { try { return /SEGRETO/.test(fs.readFileSync(`${H}/vault/notes/${f}`, 'latin1')); } catch { return false; } }));
  a = await boot(H, P0 + 1, D).catch(() => null) || a; const u = await a.ev(`window.inkwell.vault.unlock('${PASS}').then((r) => r.ok)`); const text = await a.ev(`window.inkwell.readNote('uno.md').then((r) => typeof r === 'string' ? r : JSON.stringify(r))`); await a.quit('kill');
  end(on && !clear.length && /SEGRETO/.test(text), 'encrypted vault: saved, and encrypted', { on, clear, u, text });
} else if (ONE === 'schede') {
  for (const n of ['uno', 'due', 'tre', 'quattro', 'cinque']) await open(n, 'openTab'); const L = `JSON.stringify([tabs.map((t) => t.path), tabs[activeTabIdx]?.path])`; for (let i = 0; i < 3; i++) await a.ev(`closeTab(0)`); await sleep(700); const was = await a.ev(L); await a.quit('kill');
  a = await boot(H, P0 + 1, D); const now = await a.ev(L); await a.quit('x'); a = await boot(H, P0 + 2, D); const again = await a.ev(L); await a.quit('kill'); end(was === now && now === again && JSON.parse(was)[0].length === 2, 'closed tabs stay closed, even if Amelie is killed', [was, now, again]);
}
