// Many tabs: names stay readable, the wheel runs along the strip, and ▾ N lists them all by full name.
// Real mouse and keyboard. run: npm run test:tablist
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { spawn } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), PORT = +(process.env.PORT || 9700), H = `/tmp/amelie-tablist-${PORT}`, V = `${H}/vault/notes`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.rmSync(H, { recursive: true, force: true }); for (const d of ['Work/Northwind', 'Homelab']) fs.mkdirSync(`${V}/${d}`, { recursive: true }); fs.mkdirSync(`${H}/.local/share/amelie`, { recursive: true });
const names = []; for (let i = 0; i < 23; i++) names.push(`${i % 2 ? 'Homelab' : 'Work/Northwind'}/${['Production servers', 'Backup plan', 'Firewall rules', 'Meeting notes', 'Invoices'][i % 5]} ${String(i).padStart(2, '0')}`);
names.push('Homelab/Doppione', 'Work/Northwind/Doppione'); for (const n of names) fs.writeFileSync(`${V}/${n}.md`, `# ${n}\n\ntesto\n`);
fs.writeFileSync(`${V}/Homelab/hello.py`, 'print(1)\n');
fs.writeFileSync(`${H}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: `${H}/vault`, encryption: { enabled: false } })); fs.writeFileSync(`${H}/.local/share/amelie/settings.json`, JSON.stringify({ language: 'en', autoSaveSeconds: 600, sync: { enabled: false } }));
const D = 400 + (PORT % 200), X = spawn('Xvfb', [`:${D}`, '-screen', '0', '1400x900x24'], { stdio: 'ignore' }); await sleep(700);
const env = { ...process.env, HOME: H, DISPLAY: `:${D}`, WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11', DBUS_SESSION_BUS_ADDRESS: 'disabled:', AMELIE_TEST: '1' }; delete env.XDG_CONFIG_HOME; delete env.ELECTRON_RUN_AS_NODE;
const app = spawn(process.env.APP || `${REPO}/node_modules/electron/dist/electron`, [...(process.env.APP ? [] : [REPO]), `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11', '--disable-gpu'], { env, stdio: 'ignore', detached: true });
const stop = () => { try { process.kill(-app.pid, 'SIGKILL'); } catch {} X.kill(); }; process.on('exit', stop); setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 60000).unref();
let bad = 0, n = 0; const check = (name, ok, d) => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : '  ' + JSON.stringify(d)}`); };
try {
  let t; for (let i = 0; i < 100 && !t; i++) { await sleep(200); try { t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => /index\.html/.test(x.url)); } catch {} }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; }); let id = 0; const pend = new Map(), errs = []; ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description?.split('\n')[0]); pend.get(m.id)?.(m.result); };
  const send = (method, params = {}) => new Promise((r) => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); }); await send('Runtime.enable'); await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const ev = async (x) => { const r = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) errs.push(r.exceptionDetails.exception?.description?.split('\n')[0]); return r.result?.value; }, js = async (x) => JSON.parse(await ev(`JSON.stringify(${x})`) || 'null');
  for (let i = 0; i < 60; i++) { if (await ev(`!document.documentElement.hasAttribute('data-booting') && flattenTree(state.notes).length >= 25`)) break; await sleep(200); }
  const at = (sel) => js(`(() => { const e = ${sel}; if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  const click = async (sel) => { const p = await at(sel); if (!p) return false; for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', clickCount: 1 }); await sleep(250); return true; };
  const key = async (k) => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38 }[k] }); await sleep(120); };
  const q = (s) => `document.querySelector(${JSON.stringify(s)})`, shown = (i) => ev(`getComputedStyle(document.getElementById('${i}')).display !== 'none'`), shot = async (f) => process.env.SHOTS && fs.writeFileSync(`${process.env.SHOTS}/${f}.png`, Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  const open = (k) => ev(`(async () => { for (const p of ${JSON.stringify(names)}.slice(0, ${k})) await openTab(flattenTree(state.notes).find((x) => x.path === p + '.md')); })()`);
  const active = () => ev(`tabs[activeTabIdx]?.path`), count = () => ev('tabs.length'), rows = () => js(`[...document.querySelectorAll('.tab-row')].map((r) => [r.querySelector('.tab-row-name').textContent, r.querySelector('.tab-row-folder')?.textContent || '', r.querySelector('.tab-ext')?.textContent || ''])`);
  await open(4); check('few tabs: no list button', !await shown('tab-more-btn'));
  await open(25); await ev(`openCodeFile(flattenTree(state.notes).find((x) => /hello\\.py$/.test(x.path)))`); await sleep(500); const total = await count();
  check('many tabs: the button is there with their number', await shown('tab-more-btn') && +await ev(q('#tab-more-n') + '.textContent') === total, total);
  check('names stay readable (120px or more)', await ev(`Math.round(${q('.note-tab')}.getBoundingClientRect().width)`) >= 120);
  check('the tab you are on is in view', await ev(`(() => { const l = ${q('#tab-list')}.getBoundingClientRect(), a = ${q('.note-tab.active')}.getBoundingClientRect(); return a.left >= l.left - 1 && a.right <= l.right + 1; })()`));
  const p = await at(q('#tab-list')), s0 = await ev(q('#tab-list') + '.scrollLeft'); await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p[0], y: p[1], deltaX: 0, deltaY: -700 }); await sleep(300); const s1 = await ev(q('#tab-list') + '.scrollLeft');
  check('the wheel runs along the strip', s1 < s0 - 300, [s0, s1]);
  await ev('renderTabBar()'); check('redrawing the strip leaves it where it was', Math.abs(await ev(q('#tab-list') + '.scrollLeft') - s1) < 2);
  await click(q('#tab-more-btn')); check('a click opens the list, ready to type', await shown('tab-list-pop') && await ev(`document.activeElement.id`) === 'tab-list-q'); await shot('tl1');
  let r = await rows(); check('every tab, full name and folder', r.length === total && r.some((x) => x[0] === 'Production servers 00' && x[1] === 'Work / Northwind'), r.slice(0, 3));
  check('two notes with one name are told apart', new Set(r.filter((x) => x[0] === 'Doppione').map((x) => x[1])).size === 2);
  check('the list stays inside the window', await ev(`(() => { const b = ${q('#tab-list-pop')}.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight; })()`));
  await send('Input.insertText', { text: 'backup' }); await sleep(250); r = await rows(); check('typing narrows it', r.length === 5 && r.every((x) => /Backup/.test(x[0])), r); await shot('tl2');
  await key('ArrowDown'); await key('Enter'); await sleep(400); check('arrow + Enter goes there and closes the list', /Backup plan 06/.test(await active()) && !await shown('tab-list-pop'), await active());
  await click(q('#tab-more-btn')); await click(`[...document.querySelectorAll('.tab-row')].find((x) => { const a = x.getBoundingClientRect(), b = document.getElementById('tab-list-rows').getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom && !x.classList.contains('active'); })`); await sleep(300);
  check('a click on a row goes there', !/Backup plan 06/.test(await active()) && !await shown('tab-list-pop'), await active());
  const now = await active(); await click(q('#tab-more-btn')); await click(`[...document.querySelectorAll('.tab-row:not(.active) .tab-close')].find((x) => { const a = x.getBoundingClientRect(), b = document.getElementById('tab-list-rows').getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom; })`);
  check('its ✕ closes that tab, the list stays open, you stay where you were', await count() === total - 1 && await shown('tab-list-pop') && await active() === now && (await rows()).length === total - 1, [await count(), await active(), now]);
  await send('Input.insertText', { text: 'zzz' }); await sleep(200); check('nothing found: says so', /No tab found/.test(await ev(q('#tab-list-rows') + '.textContent')));
  await key('Escape'); check('Escape closes it', !await shown('tab-list-pop')); await click(q('#tab-more-btn')); await click(q('#editor-container')); check('so does a click outside', !await shown('tab-list-pop'));
  // Close the others with text not saved yet, in the tab that stays and in one that goes.
  const write = async (path, text) => { await ev(`switchTab(tabs.findIndex((t) => t.path === ${JSON.stringify(path)}))`); await ev(`setViewMode('edit')`); await sleep(300); await click(`[...document.querySelectorAll('#editor-container .cm-line')].find((l) => /testo/.test(l.textContent))`); await send('Input.insertText', { text }); await sleep(100); };
  const A = await js(`tabs.filter((t) => !t.type).map((t) => t.path).slice(0, 2)`); await write(A[0], 'UNO'); await write(A[1], 'DUE');
  // "Open in a new tab" (A[1] is on screen with text not saved yet)
  const menu = (path) => ev(`(async () => { state.contextTarget = flattenTree(state.notes).find((x) => x.path === ${JSON.stringify(path)}); document.getElementById('ctx-open-new-tab').click(); await new Promise(r => setTimeout(r, 400)); })()`);
  { const was = await count(); await menu(A[0]); check('"open in a new tab" on an open note goes to its tab, no second one', await count() === was && await active() === A[0], [was, await count(), await active()]);
    await menu(A[1]); check('and its unsaved text is still there', await active() === A[1] && /DUE/.test(await ev(`_cmHandle.view.state.doc.toString()`)) && await count() === was);
    await ev(`closeTab(tabs.findIndex((t) => !t.type && ![${JSON.stringify(A[0])}, ${JSON.stringify(A[1])}].includes(t.path)))`); await sleep(300);
    const gone = await ev(`flattenTree(state.notes).find((x) => /\\.md$/.test(x.path) && !tabs.some((t) => t.path === x.path)).path`); await menu(gone); check('a note not open still gets its own tab', await count() === was && await active() === gone, [was, await count(), gone]);
    await ev(`switchTab(tabs.findIndex((t) => t.path === ${JSON.stringify(A[1])}))`); await sleep(300); }
  await click(q('#tab-more-btn'));
  { const low = [];
    const was = await ev('state.theme || "serekkr"'), all = await js('Object.keys(THEMES)'); for (const th of all) { await ev(`applyTheme('${th}')`); await sleep(60); const r = await js(`(() => { const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true }), L = (...f) => { c.clearRect(0, 0, 1, 1); for (const x of f) { c.fillStyle = x; c.fillRect(0, 0, 1, 1); } const d = [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).map((x) => { x /= 255; return x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * d[0] + .7152 * d[1] + .0722 * d[2]; }, C = (x, y) => (Math.max(x, y) + .05) / (Math.min(x, y) + .05); const o = getComputedStyle(${q('#tab-list-others')}), p = getComputedStyle(${q('#tab-list-pop')}).backgroundColor; return [C(L(o.color), L(p, o.backgroundColor)), C(L(p, o.borderTopColor), L(p))]; })()`); if (!(r[0] >= 4.5 && r[1] >= 1.25)) low.push([th, r]); if (/onedark|light/.test(th)) await shot('tl-' + th); }
    await ev(`applyTheme(${JSON.stringify(was)})`); check('"Close the others" is a button you can read in every theme', all.length > 8 && !low.length && await ev(`getComputedStyle(${q('#tab-list-others')}).borderTopWidth === '1px' && ${q('#tab-list-others')}.offsetWidth > 300`), low); await shot('tl-others'); const at = await js(`(() => { const r = ${q('#tab-list-others')}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`); await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0], y: at[1] }); await sleep(250); await shot('tl-hover'); }
  await click(q('#tab-list-others')); await sleep(900);
  check('Close the others: only the one you are on is left', await count() === 1 && await active() === A[1], [await count(), await active()]);
  check('and nothing written is lost', /UNO/.test(fs.readFileSync(`${V}/${A[0]}`, 'utf8')) && /DUE/.test(fs.readFileSync(`${V}/${A[1]}`, 'utf8')), A.map((x) => fs.readFileSync(`${V}/${x}`, 'utf8')));
  check('the button goes away again', !await shown('tab-more-btn'));
  await open(25); await ev(`(() => { const e = document.querySelectorAll('.note-tab')[3]; const r = e.getBoundingClientRect(); showTabContextMenu(new MouseEvent('contextmenu', { clientX: 400, clientY: 30 }), 3); })()`); const keep = await ev('tabs[3].path'); await click(q('#tctx-close-others')); await sleep(400);
  check('also from the right-click menu, keeping THAT tab', await count() === 1 && await active() === keep, [await count(), await active(), keep]);
  const say = []; for (const l of ['it', 'en', 'de', 'es', 'fr', 'pl', 'ro']) { await ev(`window.i18n.applyLanguage('${l}')`); say.push(await ev(`${q('#tab-list-q')}.placeholder + '|' + ${q('#tab-list-others')}.textContent`)); } check('in the 7 languages', new Set(say).size === 7 && say.every((x) => !/tab\./.test(x)), say);
  check('no errors in the page', errs.length === 0, errs);
} catch (e) { check('run', false, e.stack); }
stop(); await sleep(300); fs.rmSync(H, { recursive: true, force: true }); console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
