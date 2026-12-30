// hello.py beside the notes: seen, opened, edited, saved as typed, and run in the terminal.
// Drives the real app with real keys. (needs xvfb-run; PORT=, APP=<unpacked binary>, SHOT=<png>)
import fs from 'node:fs';
import { spawn, execSync, execFileSync } from 'node:child_process';
const REPO = process.cwd(), APP = process.env.APP || '', PORT = Number(process.env.PORT) || 9438;
const HOME = `/tmp/amelie-code-test-${PORT}`, VAULT = `${HOME}/vault`, N = `${VAULT}/notes`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); } catch { console.log('SKIP: no xvfb-run'); process.exit(0); }
const results = [];
const check = (name, pass, detail = '') => { results.push(!!pass); console.log(`${pass ? 'ok  ' : 'FAIL'}  ${name}${pass ? '' : `\n        ${JSON.stringify(detail)}`}`); };
const until = async (f, ms = 6000) => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await f(); if (v) return v; await sleep(80); } return v; };
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${N}/prove/node_modules/x`, { recursive: true });
const put = (p, d) => fs.writeFileSync(`${N}/${p}`, d), get = (p) => { try { return fs.readFileSync(`${N}/${p}`, 'utf8'); } catch { return null; } };
put('nota.md', '---\ncreated: 2026-09-01 10:00\n---\n\nUna nota.\n');
put('prove/hello.py', 'def ciao(nome):\n    # saluta\n    print("ciao", nome)\n\nciao("Torino")\n');
put('prove/win.txt', 'uno\r\ndue\r\n'); put('prove/altro.sh', 'echo hi\n'); put('prove/latin.txt', Buffer.from([0x63, 0xe8]));
put('prove/node_modules/x/i.js', '1'); put('schizzo.draw', '{"type":"excalidraw","elements":[]}');
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));
const bin = APP || `${REPO}/node_modules/electron/dist/electron`;
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', bin, ...(APP ? [] : ['.']), `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11', '--disable-gpu'],
  { cwd: REPO, env: { ...process.env, HOME, AMELIE_TEST: '1', ELECTRON_RUN_AS_NODE: undefined, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', DBUS_SESSION_BUS_ADDRESS: 'disabled:' }, detached: true, stdio: 'ignore' });
const stop = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
setTimeout(() => { console.error('TIMEOUT'); stop(); process.exit(2); }, 60000);
const connect = async (t) => {
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pend = new Map(), errors = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description?.split('\n').slice(0, 2).join(' ')); pend.get(m.id)?.(m); pend.delete(m.id); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (x) => { const m = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); return m.result?.exceptionDetails ? 'ERR ' + m.result.exceptionDetails.exception?.description?.split('\n')[0] : m.result?.result?.value; };
  return { ws, send, ev, errors };
};
const list = async () => { try { return await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); } catch { return []; } };
try {
  const target = await until(async () => (await list()).find((t) => t.type === 'page' && /index\.html/.test(t.url)), 30000);
  if (!target) throw new Error('app did not start');
  const { send, ev, errors } = await connect(target); await send('Runtime.enable');
  await until(() => ev(`typeof loadTree === 'function' && !document.documentElement.hasAttribute('data-booting') && !!document.querySelector('.tree-note')`), 20000);
  await ev(`state.openFolders.add('prove'); loadTree()`); await sleep(300);
  const row = (p) => `[...document.querySelectorAll('.tree-note')].find((e) => e.dataset.path === ${JSON.stringify(p)})`;
  const click = async (p) => { await ev(`${row(p)}.click()`); await sleep(350); };
  const doc = () => ev(`_codeEd.view.state.sliceDoc()`);
  const caret = (pos) => ev(`(() => { const v = _codeEd.view; v.focus(); v.dispatch({ selection: { anchor: ${pos} } }); return v.hasFocus; })()`);
  const key = async (k, code, vk, modifiers = 0) => { for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, modifiers }); };
  const type = (t) => send('Input.insertText', { text: t });
  const rows = () => ev(`[...document.querySelectorAll('.tree-note')].map((e) => e.innerText.replace(/\\s+/g, ' '))`);

  const r0 = await rows();
  check('the files are in the list, extension and all', ['hello.py </>', 'altro.sh </>', 'win.txt </>'].every((x) => r0.includes(x)), r0);
  check('node_modules is not', !(await ev(`!!document.querySelector('[data-folder*="node_modules"]')`)));
  await click('prove/hello.py');
  const src = get('prove/hello.py');
  check('a click opens the text', (await until(async () => (await doc()) === src)) && await ev(`document.getElementById('editor-container').style.display === 'none' && document.getElementById('code-overlay').offsetHeight > 300`), await doc());
  check('no band on the line of the caret, as in the notes', await ev(`!document.querySelector('#code-mount .cm-activeLine, #code-mount .cm-activeLineGutter') && new Set([...document.querySelectorAll('#code-mount .cm-line')].map((l) => getComputedStyle(l).backgroundColor)).size === 1`));
  check('in colour', await ev(`['keyword','string','comment','builtin'].every((c) => document.querySelector('#code-mount .cm-hl-' + c))`), await ev(`document.querySelector('#code-mount .cm-content').innerHTML.slice(0, 600)`));
  if (process.env.SHOT) { await ev(`openTerminalAt('prove/hello.py')`); await sleep(1800); const t = (await list()).find((t) => t.type === 'iframe'); const T = await connect(t); await T.send('Input.insertText', { text: 'python3 hello.py' }); await T.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await sleep(700);
    fs.writeFileSync(process.env.SHOT, Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')); await T.ev(`document.getElementById('close-all').click()`); await sleep(200); }
  const dates = () => ev(`['created', 'edited'].map((x) => document.getElementById('code-meta-' + x).textContent)`);
  const fmt = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} · ${p(d.getHours())}:${p(d.getMinutes())}`; };
  const old = new Date(2026, 8, 1, 10, 30); fs.utimesSync(`${N}/prove/hello.py`, old, old);
  await click('nota.md');
  const box = (ids) => ev(`(${JSON.stringify(ids)}).map((i) => { const e = document.querySelector(i), r = e.getBoundingClientRect(), c = getComputedStyle(e); return [i.replace(/note|code|meta-/g, ''), Math.round(r.left), Math.round(r.top), Math.round(r.height), c.fontSize, c.color, c.backgroundColor].join(); })`);
  const asNote = await box(['#note-header', '#btn-prev-note', '#note-breadcrumb', '#meta-created-line', '#btn-note-search']);
  await click('prove/hello.py');
  const asCode = await box(['#code-header', '#btn-prev-code', '#code-crumb', '#code-meta-created', '#btn-code-search']);
  const cut = (l) => l.map((x) => x.split(',').slice(1).join()).map((x, i) => (i === 1 ? x.split(',').slice(0, 3).join() : x));
  check('the header is the one of the notes: same places, sizes, colours', JSON.stringify(cut(asNote)) === JSON.stringify(cut(asCode)), [asNote, asCode]);
  const nTabs = await ev(`tabs.length`), order = await ev(`_navigableNotes().map((n) => n.path)`), at = order.indexOf('prove/hello.py');
  await ev(`document.getElementById('btn-next-code').click()`);
  check('the arrows go on to the next file', await until(async () => (await ev(`getActiveTab().path`)) === order[at + 1]), [order, await ev(`getActiveTab().path`)]);
  await sleep(200); check('in the same tab', (await ev(`tabs.length`)) === nTabs, await ev(`tabs.map((t) => t.path)`));
  await click('prove/hello.py');
  check('created and last edited above the text', await until(async () => (await dates()).join() === [fmt(old), fmt(old)].join()) && await ev(`document.getElementById('code-meta').offsetHeight > 0`), await dates());
  await sleep(1300);
  check('opening writes nothing', get('prove/hello.py') === src);

  check('10 seconds between saves', await ev(`CODE_SAVE_MS`) === 10000);
  await ev(`CODE_SAVE_MS = 3000`);   // the same timer, without the waiting
  await caret(src.length); await type('print("fine")'); await key('Enter', 'Enter', 13); await key('Tab', 'Tab', 9);
  await sleep(1500); check('not at once', get('prove/hello.py') === src);
  check('saved by itself, exactly as typed', await until(() => get('prove/hello.py') === src + 'print("fine")\n    ', 5000), get('prove/hello.py'));
  check('last edited moves with the save, and the dates stay out of the file', (await until(async () => (await dates())[1] === fmt(fs.statSync(`${N}/prove/hello.py`).mtime))) && !/created/.test(get('prove/hello.py')), await dates());
  await key('z', 'KeyZ', 90, 2); await key('z', 'KeyZ', 90, 2); await key('z', 'KeyZ', 90, 2); await key('z', 'KeyZ', 90, 2);
  check('Ctrl+Z goes back to the file as opened, no further', await doc() === src, await doc());
  await key('s', 'KeyS', 83, 2); check('Ctrl+S saves', await until(() => get('prove/hello.py') === src), get('prove/hello.py'));

  await click('prove/win.txt'); await caret(3); await key('Enter', 'Enter', 13); await type('mezzo'); await key('s', 'KeyS', 83, 2);
  check('Windows line endings stay', await until(() => get('prove/win.txt') === 'uno\r\nmezzo\r\ndue\r\n'), get('prove/win.txt'));
  await caret(0); await type('X'); await click('nota.md');
  check('leaving saves at once', await until(() => get('prove/win.txt')?.startsWith('Xuno'), 900), get('prove/win.txt'));
  check('the note is a note again', await ev(`editor.value.includes('Una nota') && document.getElementById('code-overlay').style.display === 'none'`));
  check('and untouched', /Una nota\.\n$/.test(get('nota.md')) && !/Xuno/.test(get('nota.md')));

  await click('prove/hello.py'); put('prove/hello.py', '# dal terminale\n');
  check('a change from outside shows by itself', await until(async () => (await doc()) === '# dal terminale\n'), await doc());
  // Typed here and changed there: neither is lost, and you choose.
  await ev(`window.inkwell.code.watch(null)`);
  await caret(0); await type('mio '); put('prove/hello.py', '# altro\n');
  check('both changed: it asks, and the disk is left alone', await until(() => ev(`document.getElementById('code-conflict').style.display === ''`)) && get('prove/hello.py') === '# altro\n' && (await doc()).startsWith('mio '), [get('prove/hello.py'), await doc()]);
  await ev(`document.getElementById('code-keep-mine').click()`);
  check('"Keep mine" writes mine', await until(() => get('prove/hello.py') === 'mio # dal terminale\n'), get('prove/hello.py'));

  const rename = (p, to) => ev(`(async () => { await _applyRename(_findNode(${JSON.stringify(p)}), ${JSON.stringify(to)}); })()`);
  await caret(0); await type('Z'); await rename('prove/hello.py', 'saluti.py');
  check('rename keeps the extension and what you had just typed', get('prove/saluti.py') === 'Zmio # dal terminale\n' && get('prove/hello.py') === null && get('prove/saluti.py.md') === null, fs.readdirSync(`${N}/prove`));
  await caret(0); await type('Y'); for (let i = 0; i < 8; i++) { await sleep(500); await type('y'); }
  check('typing on does not put the save off', get('prove/saluti.py')?.startsWith('Y'), get('prove/saluti.py')); await sleep(3400);
  check('and the next save goes to the new name', get('prove/saluti.py')?.startsWith('YyyyyyyyyZ') && get('prove/hello.py') === null);
  await rename('prove/saluti.py', 'saluti'); check('a name without extension keeps the old one', get('prove/saluti.py') !== null, fs.readdirSync(`${N}/prove`));
  await rename('schizzo.draw', 'bozza'); check('a renamed drawing is still a drawing', get('bozza.draw') !== null && get('bozza.md') === null, fs.readdirSync(N));
  await ev(`duplicateNode(_findNode('prove/altro.sh'))`); check('duplicate', get('prove/altro (1).sh') === 'echo hi\n', fs.readdirSync(`${N}/prove`));
  await ev(`moveManyInto(['prove/saluti.py'], '')`); await ev(`moveManyInto(['saluti.py'], 'prove')`);
  check('move, there and back', get('prove/saluti.py')?.startsWith('Yyyyyyyyy') && get('saluti.py') === null);
  check('search finds it by what it says', (await ev(`window.inkwell.searchNotes('dal terminale').then((r) => r.map((x) => x.path))`))?.includes('prove/saluti.py'));
  await click('prove/latin.txt');
  check('a file that is not UTF-8 is not opened for editing', await ev(`document.getElementById('code-message').offsetHeight > 0 && document.getElementById('code-mount').style.display === 'none'`));
  await click('prove/altro.sh'); await key('f', 'KeyF', 70, 2); await sleep(150);
  await type('hi');
  check('Ctrl+F searches in the file, from the header', await until(() => ev(`document.activeElement.id === 'code-search-input' && document.getElementById('code-search-count').textContent === '1 / 1' && !!document.querySelector('#code-mount .cm-searchMatch')`)), await ev(`document.getElementById('code-search-count').textContent`));
  await key('Escape', 'Escape', 27);
  check('Esc closes it and goes back to the text', await ev(`_codeEd.view.hasFocus && !document.querySelector('.cm-searchMatch') && document.getElementById('code-search-bar').style.display === 'none'`));
  await caret(0); await type('Q'); await ev(`deleteNote(_findNode('prove/altro.sh'))`); await sleep(3600);
  check('deleted stays deleted, even with a save pending', get('prove/altro.sh') === null);
  await ev(`restoreLastDeletedNote()`); check('undo brings it back with what you typed', await until(() => get('prove/altro.sh') === 'Qecho hi\n'), get('prove/altro.sh'));
  check('no path out of the notes', /Invalid path/.test(await ev(`window.inkwell.code.read('../../fuori.py').catch((e) => e.message)`)));
  await click('prove/saluti.py'); await caret(0); await type('ULTIMO '); await send('Page.close');
  check('closing the window saves', await until(() => get('prove/saluti.py')?.startsWith('ULTIMO '), 4000), get('prove/saluti.py'));
  check('no errors in the page', errors.length === 0, errors);
} catch (e) { check('run', false, e.stack); } finally { stop(); await sleep(300); fs.rmSync(HOME, { recursive: true, force: true }); }
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
