// "Open terminal": a real shell, in the folder of the note, in a panel under the notes.
// Drives the real app: the real menu, real keys, a real shell. Also checks that the page
// showing the notes has no way to type into that shell.
//
//   run: npm run test:terminal     (needs xvfb-run; SHOT=<file.png> saves a picture)
import fs from 'node:fs';
import { spawn, execSync } from 'node:child_process';

const REPO = process.cwd();
const APP = process.env.APP || '';          // an unpacked build to test instead of the repo
const PORT = Number(process.env.PORT) || 9437;
const HOME = `/tmp/amelie-terminal-test-${PORT}`, VAULT = `${HOME}/vault`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); } catch { console.log('SKIP: no xvfb-run'); process.exit(0); }
const results = [];
const check = (name, pass, detail = '') => { results.push(!!pass); console.log(`${pass ? 'ok  ' : 'FAIL'}  ${name}${pass ? '' : `\n        ${JSON.stringify(detail)}`}`); };
const until = async (f, ms = 8000) => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await f(); if (v) return v; await sleep(100); } return v; };

fs.rmSync(HOME, { recursive: true, force: true });
const DIR = `${VAULT}/notes/Città d'arte/Torino`;
fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(`${DIR}/mole.md`, '---\ncreated: 2026-09-01 10:00\n---\n\nLa Mole.\n');
fs.writeFileSync(`${VAULT}/notes/radice.md`, '---\ncreated: 2026-09-01 10:00\n---\n\nIn radice.\n');
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));

const bin = APP || `${REPO}/node_modules/electron/dist/electron`;
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', bin, ...(APP ? [] : ['.']), `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11', '--disable-gpu'],
  { cwd: REPO, env: { ...process.env, HOME, AMELIE_TEST: '1', ELECTRON_RUN_AS_NODE: undefined, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', DBUS_SESSION_BUS_ADDRESS: 'disabled:' }, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
let err = ''; child.stderr.on('data', (d) => { err = (err + d).slice(-6000); });
child.on('exit', (c, sig) => { if (!stopping) console.log('      the app went away:', c, sig, err.split('\n').filter((l) => !/dbus/i.test(l)).slice(-8).join('\n')); });
let stopping = false;
const stop = () => { stopping = true; try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
setTimeout(() => { console.error('TIMEOUT'); stop(); process.exit(2); }, 60000);

try {
  const target = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page' && /index\.html/.test(t.url)); } catch {} }, 30000);
  if (!target) throw new Error('app did not start');
  const connect = async (t) => {
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let id = 0; const pend = new Map();
    ws.onmessage = (e) => { const m = JSON.parse(e.data);
      if (process.env.DEBUG && /Log.entryAdded|exceptionThrown|consoleAPI/.test(m.method)) console.log('   ', JSON.stringify(m.params).slice(0, 400));
      pend.get(m.id)?.(m); pend.delete(m.id); };
    ws.onclose = () => { for (const f of pend.values()) f({}); };
    const send = (method, params = {}) => new Promise((res) => { if (ws.readyState !== 1) return res({}); const my = ++id; pend.set(my, res); ws.send(JSON.stringify({ id: my, method, params })); });
    const ev = async (x) => { const m = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); return m.result?.exceptionDetails ? 'ERR ' + (m.result.exceptionDetails.exception?.description || '').split('\n')[0] : m.result?.result?.value; };
    return { ws, send, ev };
  };
  const { ws, send, ev } = await connect(target);
  await send('Runtime.enable'); await send('Page.enable');
  await until(() => ev(`typeof loadTree === 'function' && !document.documentElement.hasAttribute('data-booting') && !!document.querySelector('.tree-note')`), 20000);

  // The frame is a process of its own, so a debugging target of its own.
  let T = null;
  const tctx = async () => {
    if (T && T.ws.readyState === 1) return true;
    const t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'iframe' && /terminal\.html/.test(t.url));
    if (!t) return false;
    T = await connect(t); await T.send('Runtime.enable'); await T.send('Log.enable');
    return true;
  };
  const tev = async (x) => ((await tctx()) ? T.ev(x) : undefined);
  const text = () => tev(`[...document.querySelectorAll('.term:not([hidden]) .xterm-rows > div')].map((d) => d.textContent.replace(/\\u00a0/g, ' ').trimEnd()).join('\\n')`);
  const type = async (s) => { await T.send('Input.insertText', { text: s }); await T.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await T.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); };
  const menuFor = (p) => ev(`(async () => { await loadTree(); const find = (l) => { for (const n of l || []) { if (n.path === ${JSON.stringify(p)}) return n; const c = find(n.children); if (c) return c; } }; const n = find(state.notes); showContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: 200, clientY: 200 }, n); const b = document.getElementById('ctx-open-terminal'); return { shown: b.style.display !== 'none', label: b.textContent }; })()`);
  const clickEntry = () => ev(`document.getElementById('ctx-open-terminal').click()`);
  const file = (f) => { try { return fs.readFileSync(`${HOME}/${f}`, 'utf8').trim(); } catch { return ''; } };
  const alive = (pid) => { try { process.kill(pid, 0); return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; } };

  const m = await menuFor("Città d'arte/Torino/mole.md");
  check('the menu of a note offers the terminal', m?.shown && m.label, m);
  await clickEntry();
  check('the panel opens', await until(async () => (await tctx()) && /[$#>]/.test(await text() || '')), await tctx() && await text());
  if (!results.at(-1)) throw new Error('no terminal: the rest cannot run');
  await sleep(300);
  await type('pwd > ~/pwd; echo $$ > ~/pid; env > ~/env; tty > ~/tty');
  check('the shell is in the folder of the note', await until(() => file('tty') && file('pwd') === DIR), file('pwd'));
  check('it is a real terminal', /^\/dev\/pts\//.test(file('tty')), file('tty'));
  const env = file('env');
  check('the prompt keeps the last two folders only', /^PROMPT_DIRTRIM=2$/m.test(env));
  check('nothing of Electron in its environment', /^TERM=xterm-256color$/m.test(env) && !/^(ELECTRON_|APPDIR|APPIMAGE|AMELIE_TEST|CHROME_DESKTOP)/m.test(env), env.match(/^(ELECTRON_|APP|AMELIE_|CHROME_).*/gm));
  await type('printf "\\033[31mrosso\\033[0m perché ✓\\n"; seq 1 3');
  check('colours and accents show', await until(async () => /^rosso perché ✓$/m.test(await text())), await text());
  await type('seq 1 300000 > /dev/null; seq 1 200000; echo FINE');
  check('a flood of output gets to the end', await until(async () => /^FINE$/m.test(await text()), 20000), (await text()).slice(-200));
  await type('stty size > ~/size1');
  await until(() => file('size1'));
  await ev(`document.getElementById('terminal-panel').style.height = '450px'`); await sleep(500);
  await type('stty size > ~/size2'); await until(() => file('size2'));
  check('a taller panel gives the shell more rows', parseInt(file('size2')) > parseInt(file('size1')), [file('size1'), file('size2')]);

  // The notes page cannot reach the shell.
  check('the notes page has no shell channel', await ev(`typeof window.amelieTerminal`) === 'undefined');
  const reach = String(await ev(`(() => { try { return typeof document.getElementById('terminal-frame').contentWindow.amelieTerminal } catch (e) { return 'blocked ' + e.name } })()`));
  check('nor can it reach into the frame', /^blocked SecurityError/.test(reach), reach);
  await ev(`document.getElementById('terminal-frame').contentWindow.postMessage({ write: 'touch ~/HACK\\n', data: 'touch ~/HACK\\n' }, '*')`);
  await sleep(500);
  check('a message cannot type a command', !fs.existsSync(`${HOME}/HACK`));
  check('the terminal has none of the vault functions', await tev(`typeof window.inkwell`) === 'undefined');
  const others = [];
  await ev(`(() => { const f = document.createElement('iframe'); f.id = 'other'; f.srcdoc = '<p>x</p>'; document.body.append(f); })()`); await sleep(500);
  others.push(await ev(`(() => { const w = document.getElementById('other').contentWindow; const r = [typeof w.inkwell, typeof w.amelieTerminal].join(); document.getElementById('other').remove(); return r; })()`));
  check('another frame gets nothing', others[0] === 'undefined,undefined', others);

  const naked = String(await ev(`(async () => { const f = document.createElement('iframe'); f.src = 'terminal.html'; document.body.append(f); await new Promise((r) => { f.onload = r; }); let r; try { r = typeof f.contentWindow.amelieTerminal; } catch (e) { r = e.name; } f.remove(); return r; })()`));
  check('the same page framed from disk gets no shell', naked === 'undefined', naked);
  const outside = String(await tev(`Promise.all(['vendor/xterm.bundle.js', 'app.js', 'marked.min.js', '..%2fmain%2fstartupFlags.js', 'fonts/../i18n.js'].map((f) => new Promise((r) => { const s = document.createElement('script'); s.onload = () => r('loaded'); s.onerror = () => r('no'); s.src = '/' + f; document.body.append(s); }))).then((r) => r.join())`));
  check('its address serves nothing else', outside === 'loaded,no,no,no,no', outside);
  check('its font is loaded', await tev(`document.fonts.check("14px 'JetBrains Mono'") && [...document.fonts].some((f) => /JetBrains/.test(f.family) && f.status === 'loaded')`) === true);

  const combo = async (key, code) => { for (const type of ['keyDown', 'keyUp']) await T.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: key.charCodeAt(0), modifiers: 10 }); };
  await tev(`amelieTerminal.copy('echo incollato > ~/paste')`); await sleep(200);
  await combo('V', 'KeyV'); await sleep(400);
  check('a paste waits for Enter', file('paste') === '' && /echo incollato/.test(await text()), await text());
  await type('');
  check('Ctrl+Shift+V pastes', await until(() => file('paste') === 'incollato'), file('paste'));

  // Theme, second terminal, outside the vault.
  const bg0 = await tev(`getComputedStyle(document.body).backgroundColor`);
  await ev(`(() => { const k = Object.keys(THEMES).find((k) => k !== state.theme && _themeVarsFromCss(k)['--bg-0'] && _themeVarsFromCss(k)['--bg-0'] !== _themeVarsFromCss(state.theme)['--bg-0']); const o = state.theme; applyTheme(k); window.__old = o; })()`);
  check('the colours follow the theme', await until(async () => (await tev(`getComputedStyle(document.body).backgroundColor`)) !== bg0, 3000), bg0);
  await ev(`applyTheme(window.__old)`); await sleep(300);
  if (process.env.SHOT) { await type("clear; ls -la; echo 'Ciao da Amelie'"); await sleep(600); fs.writeFileSync(process.env.SHOT, Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')); }
  await menuFor('radice.md'); await clickEntry();
  check('a second one opens in its own tab', await until(async () => (await tev(`document.querySelectorAll('.tab').length`)) === 2 && /[$#>]/.test(await text() || '')));
  await sleep(300); await type('pwd > ~/pwd2; echo $$ > ~/pid2');
  check('in its own folder', await until(() => file('pwd2') === `${VAULT}/notes`), file('pwd2'));
  check('a folder outside the vault is refused', /Invalid path/.test(await tev(`amelieTerminal.open({ path: '../../..' }).then((r) => r.error)`) || ''));

  await type('exit');
  check('"exit" closes its tab', await until(async () => (await tev(`document.querySelectorAll('.tab').length`)) === 1));
  const pid = Number(file('pid'));
  check('the first shell is still running', alive(pid), pid);
  await tev(`document.getElementById('close-all').click()`);
  check('× closes the panel and its shell', await until(async () => !alive(pid) && await ev(`document.getElementById('terminal-panel').style.display`) === 'none'), pid);
  await menuFor("Città d'arte/Torino"); await clickEntry();
  await until(async () => /[$#>]/.test(await text() || '')); await sleep(300);
  await type('pwd > ~/pwd3; echo $$ > ~/pid3');
  check('it opens again, on a folder too', await until(() => file('pid3') && file('pwd3') === DIR), file('pwd3'));
  const pid3 = Number(file('pid3'));
  await send('Page.reload');
  check('no shell is left behind when the page goes', await until(() => !alive(pid3)), pid3);
  ws.close();
} catch (e) { check('run', false, e.stack); } finally { stop(); }
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
