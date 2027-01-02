// Five faults found by the full check on Windows (02/01/2027), all in the shared code:
//   · the GPU switch was wiped by the Settings saving themselves;
//   · Restore showed folders only, so a .tar.gz could not be chosen;
//   · tags at the top of a note with Windows line ends were not seen;
//   · an encrypted vault brought by the sync asked for its password only at the next start;
//   · a note opened for reading was drawn twice.
// run: node test/windows-qa-faults.cdp.mjs
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { spawn } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), PORT = +(process.env.PORT || 9800), H = `/tmp/amelie-winqa-${PORT}`, V = `${H}/vault`, N = `${V}/notes`, S = `${H}/.local/share/amelie`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); fs.rmSync(H, { recursive: true, force: true }); fs.mkdirSync(N, { recursive: true }); fs.mkdirSync(S, { recursive: true });
fs.writeFileSync(`${S}/amelie.json`, JSON.stringify({ vaultPath: V, encryption: { enabled: false } })); fs.writeFileSync(`${S}/settings.json`, '{}');
fs.writeFileSync(`${N}/win.md`, '---\r\ntitle: W\r\ntags: alfa, beta\r\n---\r\ntesto\r\n'); fs.writeFileSync(`${N}/lin.md`, '---\ntags: gamma\n---\ntesto\n'); fs.writeFileSync(`${N}/a.md`, 'uno\n');
fs.writeFileSync(`${H}/b.tar.gz`, 'x'); fs.mkdirSync(`${H}/copia`);
const D = 400 + (PORT % 200), X = spawn('Xvfb', [`:${D}`, '-screen', '0', '1280x860x24'], { stdio: 'ignore' }); await sleep(700);
const env = { ...process.env, HOME: H, DISPLAY: `:${D}`, WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11', DBUS_SESSION_BUS_ADDRESS: 'disabled:', AMELIE_TEST: '1' }; delete env.XDG_CONFIG_HOME; delete env.ELECTRON_RUN_AS_NODE;
const app = spawn(process.env.APP || `${REPO}/node_modules/electron/dist/electron`, [...(process.env.APP ? [] : [REPO]), `--inspect=${PORT + 100}`, `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11'], { env, stdio: 'ignore', detached: true });
const stop = () => { try { process.kill(-app.pid, 'SIGKILL'); } catch {} X.kill(); }; process.on('exit', stop); setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 60000).unref();
let bad = 0, n = 0; const check = (name, ok, d) => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : '  ' + JSON.stringify(d)}`); };
const dial = async (port, pick) => { let t; for (let i = 0; i < 100 && !t; i++) { await sleep(200); try { t = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(pick); } catch {} }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; }); let id = 0; const w = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); w.get(m.id)?.(m.result || {}); };
  const send = (method, params = {}) => new Promise((r) => { w.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  return { send, ev: async (x) => { const r = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true }); return r.exceptionDetails ? 'ERR ' + r.exceptionDetails.exception?.description?.slice(0, 300) : r.result?.value; } }; };
const until = async (f, ms = 8000) => { for (let i = 0; i < ms / 150; i++) { const v = await f(); if (v && !String(v).startsWith('ERR')) return v; await sleep(150); } return false; };
const cfg = () => JSON.parse(fs.readFileSync(`${S}/settings.json`, 'utf8'));
try {
  const { ev, send } = await dial(PORT, (x) => /index\.html/.test(x.url)), main = await dial(PORT + 100, () => true);
  await until(() => ev(`!document.documentElement.hasAttribute('data-booting') && flattenTree(state.notes).length === 3`)); await ev(`document.getElementById('amelie-firstrun')?.remove()`);
  const E = `process.mainModule.require('electron')`;
  const click = async (q) => { const p = JSON.parse(await ev(`(() => { const r = document.querySelector(${JSON.stringify(q)}).getBoundingClientRect(); return JSON.stringify([r.x + r.width / 2, r.y + r.height / 2]); })()`)); for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', clickCount: 1 }); await sleep(250); };
  // — tags
  await ev(`document.querySelector('[data-view="tags"]')?.click(); renderTagsView?.()`).catch(() => {});
  const tags = await until(() => ev(`(() => { const t = [...document.querySelectorAll('.tag-group')].map((e) => e.dataset.tag).sort().join(); return t; })()`));
  check('tags are seen with Windows line ends too', tags === 'alfa,beta,gamma', tags);
  check('and the header is read the same way', await ev(`(() => { const r = parseFrontmatter('---\\r\\ntitle: W\\r\\ntags: a, b\\r\\n---\\r\\nciao\\r\\n'), q = parseFrontmatter('---\\r\\nsolo una riga\\r\\n---\\r\\nciao'); return r.fm.title === 'W' && r.fm.tags === 'a, b' && r.body === 'ciao\\r\\n' && q.body.startsWith('---'); })()`));
  // — a note opened for reading is drawn once
  await ev(`window.__n = 0; { const p = updatePreview; updatePreview = function () { window.__n++; return p.apply(this, arguments); }; } _stickyViewMode = 'preview'; void 0`);
  const open = (p) => ev(`openNote(flattenTree(state.notes).find((x) => x.path === '${p}'))`);
  await open('a.md'); await sleep(500); await ev('__n = 0'); await open('lin.md'); await sleep(600);
  check('a note opened for reading is drawn once, and is there', await ev('__n') === 1 && /testo/.test(await ev(`document.getElementById('preview-content').textContent`)), await ev('__n'));
  await ev('__n = 0; switchTab(activeTabIdx)'); await sleep(400); check('coming back to it: once', await ev('__n') === 1, await ev('__n'));
  // — GPU
  await ev(`document.getElementById('btn-settings').click()`); await sleep(700);
  for (const [id, key, want] of [['cfg-disable-gpu', 'disableGpu', true]]) {
    await ev(`{ const t = document.getElementById('${id}'); t.click(); }`); await sleep(900); check(`${id}: saved`, cfg()[key] === want, cfg());
    await ev(`saveSettings()`); await sleep(300); check(`${id}: still there after the Settings are saved again`, cfg()[key] === want, cfg());
    await ev(`{ const a = document.getElementById('cfg-autosave'); a.dispatchEvent(new Event('change', { bubbles: true })); }`); await sleep(500); check(`${id}: and after another setting changes`, cfg()[key] === want, cfg());
    await ev(`{ const t = document.getElementById('${id}'); t.click(); }`); await sleep(900); check(`${id}: switched back`, !!cfg()[key] !== want, cfg());
  }
  // — restore
  await main.ev(`{ const d = ${E}.dialog; globalThis.__ask = []; d.showOpenDialog = async (...a) => { const o = a.at(-1); __ask.push(o.properties.join()); globalThis.__title = o.title; return { canceled: true, filePaths: [] }; }; } void 0`);
  await ev(`document.querySelector('.tab-btn[data-tab="sync"]').click()`); await sleep(300);
  for (const [v, want] of [['file', 'openFile'], ['folder', 'openDirectory']]) { await click('#btn-restore-vault'); const box = await ev(`(() => { const m = document.getElementById('restore-menu'), r = m?.getBoundingClientRect(); return !!r && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && document.elementFromPoint(r.x + 20, r.y + 15)?.closest('#restore-menu') === m; })()`);
    check(`Restore asks; the menu is on top and inside the window (${v})`, box === true, box); if (process.env.SHOT && v === 'file') fs.writeFileSync(process.env.SHOT, Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
    await click(`#restore-menu [data-v="${v}"]`); await sleep(300); const ask = await main.ev('__ask.at(-1)'); check(`${v}: the system window is asked for ${want} alone`, ask === want && !(await ev(`!!document.getElementById('restore-menu')`)), ask);
    const title = await main.ev('__title'); check(`${v}: and its title says so`, v === 'file' ? /\.tar\.gz/.test(title) : !/tar/.test(title) && title.length > 3, title); }
  await click('#btn-restore-vault'); for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(200);
  check('Esc closes the menu alone, the Settings stay', await ev(`!document.getElementById('restore-menu') && getComputedStyle(document.getElementById('settings-modal')).display !== 'none'`) && await main.ev('__ask.length') === 2);
  // — an encrypted vault arrives with the sync
  await ev(`window.inkwell.vault.enableEncryption('password-prova','aes',false).then((r) => r.ok)`); await until(() => fs.existsSync(`${N}/a.enc`)); await sleep(500);
  const hdr = fs.readFileSync(`${V}/.amelie-vault.json`), enc = fs.readFileSync(`${N}/a.enc`);
  await ev(`window.inkwell.vault.disableEncryption('password-prova').then((r) => r.ok)`); await until(() => fs.existsSync(`${N}/a.md`) && !fs.existsSync(`${V}/.amelie-vault.json`)); await sleep(500);
  const status = () => main.ev(`${E}.BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('sync:statusUpdate', { op: 'twoway', status: 'ok', unchanged: true })); void 0`);
  const asks = () => ev(`getComputedStyle(document.getElementById('unlock-overlay')).display !== 'none'`);
  await status(); await sleep(900); check('a plain vault: a sync asks nothing', await asks() === false);
  await ev(`document.getElementById('btn-close-settings')?.click()`); await ev(`{ const i = tabs.findIndex((t) => t.path === 'lin.md'); if (i >= 0) switchTab(i); }`); await sleep(400);
  await ev(`(async () => { setViewMode('edit'); await openNote(flattenTree(state.notes).find((x) => x.path === 'lin.md')); editor.value = 'appena scritto'; getActiveTab().content = 'appena scritto'; getActiveTab().isDirty = true; })()`);
  fs.writeFileSync(`${N}/arrivata.enc`, enc); fs.writeFileSync(`${V}/.amelie-vault.json`, hdr); await status();
  check('the encrypted vault arrived: the password is asked at once', await until(asks));
  check('what was being written is on disk', /appena scritto/.test(fs.readFileSync(`${N}/lin.md`, 'utf8')));
  await ev(`document.getElementById('unlock-pass').value = 'password-prova'; document.getElementById('unlock-btn').click()`);
  check('with the password the note that arrived opens', await until(() => ev(`window.inkwell.readNote('arrivata.md').then((t) => /uno/.test(t))`)));
  check('and the ones written here are now encrypted, text kept', await until(() => !fs.existsSync(`${N}/lin.md`) && fs.existsSync(`${N}/lin.enc`)) && await ev(`window.inkwell.readNote('lin.md').then((t) => /appena scritto/.test(t))`) === true, fs.readdirSync(N));
  await status(); await sleep(900); check('the next sync does not ask again', await asks() === false);
} catch (e) { bad++; console.log('BROKEN', e.stack); } finally { stop(); await sleep(300); fs.rmSync(H, { recursive: true, force: true }); }
console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
