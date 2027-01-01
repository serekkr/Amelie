// A strip full of tabs shows whole tabs only, and leaves the window something to be dragged by.
// REAL presses on the virtual screen (XTEST): on a drag region the window manager gets them and
// the page hears nothing. Needs python3-xlib. run: npm run test:tabdrag
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { spawn, execFileSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), PORT = +(process.env.PORT || 9760), H = `/tmp/amelie-tabdrag-${PORT}`, V = `${H}/vault/notes/Work`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.rmSync(H, { recursive: true, force: true }); fs.mkdirSync(V, { recursive: true }); fs.mkdirSync(`${H}/.local/share/amelie`, { recursive: true });
for (let i = 0; i < 24; i++) fs.writeFileSync(`${V}/Production servers ${i}.md`, `# ${i}\n`);
fs.writeFileSync(`${H}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: `${H}/vault`, encryption: { enabled: false } })); fs.writeFileSync(`${H}/.local/share/amelie/settings.json`, JSON.stringify({ language: 'en' }));
const D = `:${400 + (PORT % 200)}`, X = spawn('Xvfb', [D, '-screen', '0', '1600x900x24'], { stdio: 'ignore' }); await sleep(700);
const env = { ...process.env, HOME: H, DISPLAY: D, WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11', DBUS_SESSION_BUS_ADDRESS: 'disabled:', AMELIE_TEST: '1' }; delete env.XDG_CONFIG_HOME; delete env.ELECTRON_RUN_AS_NODE; delete env.XAUTHORITY;
const app = spawn(process.env.APP || `${REPO}/node_modules/electron/dist/electron`, [...(process.env.APP ? [] : [REPO]), `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11', '--disable-gpu'], { env, stdio: 'ignore', detached: true });
const stop = () => { try { process.kill(-app.pid, 'SIGKILL'); } catch {} X.kill(); }; process.on('exit', stop); setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 60000).unref();
let bad = 0, n = 0; const check = (name, ok, d) => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : '  ' + JSON.stringify(d)}`); };
try {
  let t; for (let i = 0; i < 100 && !t; i++) { await sleep(200); try { t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => /index\.html/.test(x.url)); } catch {} }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; }); let id = 0; const pend = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m.result); pend.delete(m.id); };
  const send = (method, params = {}) => new Promise((r) => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (x) => { const r = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result?.value; };
  for (let i = 0; i < 60; i++) { if (await ev(`typeof flattenTree === 'function' && !document.documentElement.hasAttribute('data-booting') && flattenTree(state.notes).length >= 24`)) break; await sleep(200); }
  await ev(`window.__md = 0; window.addEventListener('mousedown', (e) => { window.__md++; e.preventDefault(); e.stopImmediatePropagation(); }, true); 1`);
  // One real press at a point of the page. true = the page got it, false = it drags the window.
  const heard = async (x, y) => {
    const o = await ev(`window.__md = 0; [screenX, screenY]`);
    execFileSync('python3', ['-c', `
import sys, time
from Xlib import X, display
from Xlib.ext import xtest
d = display.Display(); x, y = int(sys.argv[1]), int(sys.argv[2])
xtest.fake_input(d, X.MotionNotify, x=x, y=y); d.sync(); time.sleep(.12)
xtest.fake_input(d, X.ButtonPress, 1); d.sync(); time.sleep(.08)
xtest.fake_input(d, X.ButtonRelease, 1); d.sync(); time.sleep(.12)`, String(Math.round(o[0] + x)), String(Math.round(o[1] + y))], { env });
    await sleep(80); return (await ev('window.__md')) > 0;
  };
  const geo = () => ev(`(() => { const R = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.right, r.width]; }; const l = document.getElementById('tab-list');
    const L = R(l), all = [...l.children].map(R), vis = all.filter((r) => r[1] > L[0] + 1 && r[0] < L[1] - 1);
    return { L, vis, cut: vis.filter((r) => r[0] < L[0] - 1 || r[1] > L[1] + 1).length, act: R(l.querySelector('.active')), gap: R(document.getElementById('tab-drag-space')), gear: R(document.getElementById('titlebar-actions')), sst: R(document.getElementById('sidebar-section-tabs')), lastIcon: R([...document.querySelectorAll('#sidebar-section-tabs .sst')].at(-1)) }; })()`);
  const inView = (g) => g.act[0] >= g.L[0] - 1 && g.act[1] <= g.L[1] + 1;
  await ev(`(async () => { for (const x of flattenTree(state.notes)) await openTab(x); })()`); await sleep(500);
  for (const [w, h] of [[1600, 900], [1310, 860], [1024, 720]]) {
    await ev(`window.resizeTo(${w}, ${h})`); await sleep(500);
    for (const [k, i] of [['last', 23], ['a middle one', 11], ['first', 0]]) {
      await ev(`switchTab(${i})`); await sleep(250); const g = await geo();
      check(`${w}px, on ${k}: no tab is cut, yours is in view, none under 120px`, g.cut === 0 && g.vis.length > 1 && inView(g) && g.vis.every((r) => r[2] >= 119.5), g);
    }
    for (const [k, i] of [['the end', 23], ['the start', 0]]) {
      await ev(`switchTab(${i})`); await sleep(250); const g = await geo();
      check(`${w}px, at ${k}: the room before the window buttons drags the window`, g.gear[1] - 24 > g.gear[0] && await heard(g.gear[1] - 24, 19) === false, g.gear);
      check(`${w}px, at ${k}: no hole between the tabs and their number`, await ev(`document.getElementById('tab-more-btn').getBoundingClientRect().left - document.getElementById('tab-list').getBoundingClientRect().right`) <= 20, g.gap);
      check(`${w}px, at ${k}: so does the band by the gear, and the tabs still take clicks`, await heard(g.gear[0] + 3, 19) === false && await heard(g.vis[0][0] + 30, 19) === true, g.gear);
    }
  }
  await ev(`window.resizeTo(1310, 860)`); await sleep(400); await ev(`switchTab(12)`); await sleep(200);
  for (const dy of [-100, 40, 40, 330, -7]) { const g = await geo(); await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: g.L[0] + 40, y: 19, deltaX: 0, deltaY: dy }); await sleep(120); }
  let g = await geo(); check('after the wheel, still whole tabs', g.cut === 0, g);
  const first = g.vis[0]; await ev(`renderTabBar()`); g = await geo(); check('redrawing does not move them', g.vis[0][0] === first[0] && g.cut === 0, [first, g.vis[0]]);
  if (process.env.SHOTS) fs.writeFileSync(`${process.env.SHOTS}/tabdrag.png`, Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  // tabs that fill the strip without overflowing: their edge used to touch the divider before the +
  const edge = []; for (let k = 12; k > 2; k--) { await ev(`(async () => { while (tabs.length > ${k}) await closeTab(tabs.length - 1); })()`); await sleep(120);
    edge.push(await ev(`(() => { const s = document.querySelector('#tab-bar .titlebar-sep'), L = document.getElementById('tab-list').getBoundingClientRect(); return [tabs.length, Math.round(s.getBoundingClientRect().left - Math.min(L.right, document.getElementById('tab-list').lastChild.getBoundingClientRect().right)), getComputedStyle(s).visibility]; })()`));
    if (k === 5 && process.env.SHOTS) fs.writeFileSync(`${process.env.SHOTS}/cinque.png`, Buffer.from((await send('Page.captureScreenshot')).data, 'base64')); }
  check('from 12 tabs down to 3: never two lines side by side before the +', edge.every((e) => e[2] === 'hidden' ? e[1] < 9 : e[1] >= 8) && new Set(edge.map((e) => e[2])).size === 2, edge);
  { const sep = () => ev(`getComputedStyle(document.querySelector('#tab-bar .titlebar-sep')).visibility`), wide = await sep(); await ev(`window.resizeTo(900, 720)`); await sleep(500); const small = await sep(); await ev(`window.resizeTo(1310, 860)`); await sleep(500);
    check('making the window smaller and larger again keeps that right', wide === 'visible' && small === 'hidden' && await sep() === 'visible', [wide, small]); }
  g = await geo(); check('with few tabs the same room drags', await heard(g.gear[1] - 24, 19) === false, g.gear);
  await ev(`(async () => { while (tabs.length > 3) await closeTab(tabs.length - 1); })()`); await sleep(300);
  g = await ev(`(() => { const l = document.getElementById('tab-list').getBoundingClientRect(), e = document.getElementById('tab-list').lastChild.getBoundingClientRect(); return [e.width, e.right, l.right]; })()`);
  check('few tabs: 200px each again, and the empty stretch drags', Math.round(g[0]) === 200 && await heard((g[1] + g[2]) / 2, 19) === false, g);
} catch (e) { check('run', false, e.stack); }
stop(); await sleep(300); fs.rmSync(H, { recursive: true, force: true }); console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
