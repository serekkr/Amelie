// Photos, audio and video have the PDF view's header: same rows, heights, buttons.
// Drives the real app with real keys. (needs xvfb-run; PORT=, APP=<unpacked binary>, SHOT=<png>)
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { spawn, execSync, execFileSync } from 'node:child_process';
const REPO = process.cwd(), APP = process.env.APP || '', PORT = Number(process.env.PORT) || 9442;
const HOME = `/tmp/amelie-viewerhead-test-${PORT}`, VAULT = `${HOME}/vault`, N = `${VAULT}/notes`;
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
const { PDFDocument, StandardFonts } = createRequire(import.meta.url)('pdf-lib');
fs.mkdirSync(`${VAULT}/attachments/pdf`, { recursive: true });
{ const d = await PDFDocument.create(); d.addPage([595, 842]); fs.writeFileSync(`${VAULT}/attachments/pdf/doc.pdf`, await d.save()); }
fs.mkdirSync(`${VAULT}/attachments/images`, { recursive: true }); fs.mkdirSync(`${VAULT}/attachments/audio`, { recursive: true });
fs.copyFileSync(`${REPO}/assets/icon.png`, `${VAULT}/attachments/images/foto.png`); fs.copyFileSync(`${REPO}/assets/icon.png`, `${VAULT}/attachments/images/altra.png`); fs.copyFileSync(`${VAULT}/attachments/pdf/doc.pdf`, `${VAULT}/attachments/pdf/zeta.pdf`);
{ const n = 8000, b = Buffer.alloc(44 + n, 128); b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40); fs.writeFileSync(`${VAULT}/attachments/audio/suono.wav`, b); }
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

  const find = (n) => `flattenTree(state.notes).find((x) => (x.attachmentName || '').endsWith('${n}'))`;
  const look = (v) => ev(`(() => { const R = (q) => { const r = document.querySelector(q).getBoundingClientRect(); return r; }, C = (q) => getComputedStyle(document.querySelector(q)), n = (x) => Math.round(x);
    const t = '#${v}-crumb', d = '#${v}-meta-created', h = '#${v}-header', bar = '#${v}-tools', b = { pdf: '#pdf-zoom-in', 'img-view': '#img-zoom-in' }['${v}'];
    const top = R(h).top, mid = (q) => n(R(q).top + R(q).height / 2 - top);
    return { path: [mid(t), n(R(t).left), C(t).fontSize], dates: [mid(d), n(R(d).left), C(d).fontSize, C(d).color], tools: b ? [n(R(h).height), n(R(bar).height), n(R(bar).left), n(R(bar).width), n(R(b).width), n(R(b).height), n(R(b + ' svg').width), C(b).backgroundColor, C('#' + '${v}'.replace('-view', '') + '-zoom-label').color, C('#' + '${v}'.replace('-view', '') + '-zoom-label').fontSize, n(R('#' + '${v}'.replace('-view', '') + '-zoom-out').left)] : [n(R(h).height)] }; })()`);
  const shot = async (n) => { if (process.env.SHOTS) fs.writeFileSync(`${process.env.SHOTS}/${n}.png`, Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')); };
  for (const z of ['1', '1.3']) {
    await ev(`document.documentElement.style.setProperty('--toolbar-zoom', '${z}')`);
    await ev(`openPdfFile(${find('doc.pdf')})`); await until(() => ev(`!!document.querySelector('#pdf-embed .textLayer')`)); await sleep(200); const p = await look('pdf'); await shot('pdf' + z);
    await ev(`openImageFile(${find('foto.png')})`); await until(() => ev(`document.getElementById('img-view-overlay').style.display === 'flex' && document.getElementById('img-view-content').naturalWidth > 0`)); await sleep(200); const i = await look('img-view'); await shot('img' + z);
    await ev(`openMediaFile(${find('suono.wav')})`); await until(() => ev(`document.getElementById('media-view-overlay').style.display === 'flex'`)); await sleep(200); const m = await look('media-view'); await shot('media' + z);
    check(`photo: path, dates and tools as in the PDF view (icons ${z}x)`, JSON.stringify(i) === JSON.stringify(p), [p, i]);
    check(`audio and video: path and dates too (icons ${z}x)`, JSON.stringify([m.path, m.dates]) === JSON.stringify([p.path, p.dates]) && m.tools[0] === p.tools[0] - p.tools[1], [p, m]);
  }
  await ev(`openImageFile(${find('foto.png')})`); await sleep(300); await ev(`document.getElementById('img-zoom-in').click()`);
  check('the zoom still works', await ev(`parseInt(document.getElementById('img-zoom-label').textContent) > 100`), await ev(`document.getElementById('img-zoom-label').textContent`));
  // The arrows
  await ev(`document.documentElement.style.setProperty('--toolbar-zoom', '1')`);
  const spots = (a) => ev(`(${JSON.stringify(a)}).map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [r.left, r.top, q.includes('crumb') ? 0 : r.width, r.height].map(Math.round).join(); })`);
  await ev(`openNote(${`flattenTree(state.notes).find((x) => x.path === 'nota.md')`})`); await sleep(400); const an = await spots(['#btn-prev-note', '#btn-next-note', '#note-breadcrumb .crumb-note']);
  const order = await ev(`_viewerFiles().map((n) => n.name)`), at = () => ev(`(() => { const t = getActiveTab(), v = _VIEWER_OF[t.type]; return { name: t.name, type: t.type, shown: getComputedStyle(document.getElementById({ pdf: 'pdf-overlay' }[t.type] || v + '-overlay')).display !== 'none', crumb: document.getElementById(v + '-crumb').textContent, tabs: tabs.length, off: ['prev', 'next'].map((d) => document.getElementById('btn-' + d + '-' + v).disabled).join() }; })()`);
  while (await ev(`tabs.some((t) => _VIEWER_OF[t.type])`)) await ev(`closeTab(tabs.findIndex((t) => _VIEWER_OF[t.type]))`);
  await ev(`openPdfFile(${find('doc.pdf')})`); await sleep(600); const base = await at();
  const ap = await spots(['#btn-prev-pdf', '#btn-next-pdf', '#pdf-crumb .crumb-note']);
  check('arrows and name sit where the notes have them', JSON.stringify(an) === JSON.stringify(ap), [an, ap]);
  const go = async (dir) => { const v = await ev(`_VIEWER_OF[getActiveTab().type]`); await ev(`document.getElementById('btn-${dir}-${v}').click()`); await sleep(700); return at(); };
  while ((await at()).off.startsWith('false')) await go('prev');
  const seen = [await at()]; for (let i = 1; i < order.length; i++) seen.push(await go('next'));
  check('forward through every file, in the order of the list', order.length === 5 && seen.map((x) => x.name).join() === order.join() && seen.every((x) => x.shown && x.crumb.endsWith(x.name)), [order, seen]);
  check('always in the same tab', seen.every((x) => x.tabs === base.tabs), seen.map((x) => x.tabs));
  check('off at the two ends', seen[0].off === 'true,false' && seen.at(-1).off === 'false,true' && seen.slice(1, -1).every((x) => x.off === 'false,false'), seen.map((x) => x.off));
  const back = []; for (let i = 1; i < order.length; i++) back.push((await go('prev')).name);
  check('and back', back.join() === [...order].reverse().slice(1).join(), back);
  await ev(`openPdfFile(${find('doc.pdf')})`); await sleep(500); await ev(`_markPdfDirty()`);
  const dir = (await at()).off.endsWith('false') ? 'next' : 'prev'; await go(dir);
  const asked = await ev(`document.getElementById('confirm-modal').textContent`);
  check('a PDF with unsaved changes: asks before leaving', /unsaved changes/.test(asked) && (await at()).name.startsWith('doc'), [asked, await at()]);
  await ev(`[...document.querySelectorAll('#confirm-modal button')].find((b) => /cancel/i.test(b.id + b.textContent)).click()`); await sleep(300);
  check('"no" stays, with the changes', (await at()).name.startsWith('doc') && await ev(`_pdfDirty`), await at());
  await ev(`_pdfDirty = false; openMediaFile(${find('suono.wav')})`); await sleep(400); await ev(`navigateViewer(document.getElementById('btn-prev-media-view').disabled ? 'next' : 'prev')`); await sleep(400);
  check('leaving a recording stops it', await ev(`getActiveTab().type === 'audio' || !document.getElementById('audio-view-content').getAttribute('src')`));
  check('no errors in the page', errors.length === 0, errors);
} catch (e) { check('run', false, e.stack); } finally { stop(); await sleep(300); fs.rmSync(HOME, { recursive: true, force: true }); }
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
