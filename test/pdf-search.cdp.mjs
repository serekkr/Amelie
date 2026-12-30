// Searching in a PDF: on every page, drawn or not, marked and scrolled to; the header is the notes'.
// Drives the real app with real keys. (needs xvfb-run; PORT=, APP=<unpacked binary>, SHOT=<png>)
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { spawn, execSync, execFileSync } from 'node:child_process';
const REPO = process.cwd(), APP = process.env.APP || '', PORT = Number(process.env.PORT) || 9440;
const HOME = `/tmp/amelie-pdfsearch-test-${PORT}`, VAULT = `${HOME}/vault`, N = `${VAULT}/notes`;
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
{ const d = await PDFDocument.create(), font = await d.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= 40; n++) { const p = d.addPage([595, 842]); p.drawText(`Pagina ${n}`, { x: 60, y: 760, size: 20, font });
    if (n % 10 === 3) { p.drawText('Trattamento dei dati', { x: 60, y: 300, size: 14, font }); p.drawText('personali (art. 13)', { x: 60, y: 280, size: 14, font }); } }
  fs.writeFileSync(`${VAULT}/attachments/pdf/lungo.pdf`, await d.save());
  const q = await PDFDocument.create(), qf = await q.embedFont(StandardFonts.TimesRoman);
  const { degrees } = createRequire(import.meta.url)('pdf-lib'); const qp = q.addPage([500, 700]); qp.drawText('Girata di lato', { x: 60, y: 600, size: 24, font: qf }); qp.setRotation(degrees(90)); fs.writeFileSync(`${VAULT}/attachments/pdf/girata.pdf`, await q.save());
  // A scan with a word written over it, and a page with text and a small picture (a logo).
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  for (const [name, w] of [['foto', 595], ['logo', 60]]) { const d = await PDFDocument.create(), im = await d.embedPng(png), p = d.addPage([595, 842]); p.drawImage(im, { x: 0, y: 0, width: w, height: w * 1.4 }); p.drawText('Firmato a Torino', { x: 60, y: 780, size: 14, font: await d.embedFont(StandardFonts.Helvetica) }); fs.writeFileSync(`${VAULT}/attachments/pdf/${name}.pdf`, await d.save()); }
  const e = await PDFDocument.create(); e.addPage([300, 300]); fs.writeFileSync(`${VAULT}/attachments/pdf/scan.pdf`, await e.save()); }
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

  const before = fs.readFileSync(`${VAULT}/attachments/pdf/lungo.pdf`);
  const openPdf = async (n) => { await ev(`openPdfFile(flattenTree(state.notes).find((x) => x.attachmentName === 'pdf/${n}.pdf' || x.attachmentName === '${n}.pdf'))`); await until(() => ev(`!!_pdfDoc && _pdfAttName.includes('${n}') && !!document.querySelector('#pdf-embed .textLayer')`)); await sleep(300); };
  const count = () => ev(`document.getElementById('pdf-search-count').textContent`);
  const marks = () => ev(`['pdf-find', 'pdf-find-current'].map((k) => [...(CSS.highlights.get(k) || [])].map(String))`);
  const inView = () => ev(`(() => { const r = [...CSS.highlights.get('pdf-find-current')][0]; if (!r) return null; const a = r.getBoundingClientRect(), b = document.getElementById('pdf-embed').getBoundingClientRect(); return a.width > 5 && a.top >= b.top && a.bottom <= b.bottom && r.startContainer.parentElement.closest('.pdf-page-wrap').dataset.page; })()`);
  const search = async (q) => { await ev(`document.getElementById('pdf-search-input').value = ''; document.getElementById('pdf-search-input').focus()`); await type(q); };

  await click('nota.md');
  const box = (ids) => ev(`(${JSON.stringify(ids)}).map((i) => { const r = document.querySelector(i).getBoundingClientRect(), c = getComputedStyle(document.querySelector(i)); return [Math.round(r.top + r.height / 2), Math.round(r.left), c.fontSize, c.color].join(); })`);
  const N1 = await box(['#note-breadcrumb', '#meta-created-line', '#btn-note-search']);
  const bar = (hdr, row, btn) => ev(`(() => { const R = (q) => document.querySelector(q).getBoundingClientRect(), h = R('${hdr}'), r = R('${row}'), b = R('${btn}'), i = R('${btn} svg'), c = getComputedStyle(document.querySelector('${btn}')); return [r.bottom, b.top, b.width, b.height, i.width, i.height].map(Math.round).join() + '|' + [c.color, c.backgroundColor, c.borderTopWidth].join(); })()`);
  await ev(`document.getElementById('editor-toolbar').classList.contains('reading-only') && document.getElementById('btn-mode-toggle').click()`); await sleep(400);
  const bars = {}; for (const z of ['1', '1.3']) { await ev(`document.documentElement.style.setProperty('--toolbar-zoom', '${z}')`); bars[z] = await bar('#note-header', '#editor-toolbar', '#toolbar-buttons [data-cmd=bullet]'); }
  await openPdf('lungo');
  for (const z of ['1.3', '1']) { await ev(`document.documentElement.style.setProperty('--toolbar-zoom', '${z}')`); const p = await bar('#pdf-header', '#pdf-header', '#pdf-tool-pen'); check(`the tools row is the notes' one: height, buttons, colours (icons ${z}x)`, p === bars[z], [bars[z], p]); }
  const P1 = await box(['#pdf-crumb', '#pdf-meta-created', '#btn-pdf-search']);
  check('path, dates and lens sit where the notes have them', N1.map((x) => x.split(',')[0]).join() === P1.map((x) => x.split(',')[0]).join() && N1.slice(1).join() === P1.slice(1).join(), [N1, P1]);

  const lens = async () => { const [x, y] = await ev(`(() => { const r = document.getElementById('btn-pdf-search').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`); for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); };
  const open = () => ev(`document.activeElement.id === 'pdf-search-input' && document.getElementById('pdf-search-bar').getBoundingClientRect().width > 100`);
  await lens(); check('a mouse click on the lens opens the field, ready to type', await open()); await lens(); check('another click closes it', !(await open()));
  await key('f', 'KeyF', 70, 2); check('Ctrl+F opens the field', await ev(`document.activeElement.id === 'pdf-search-input'`));
  await type('TRATTAMENTO dei');
  check('found on pages never drawn: 3, 13, 23, 33', await until(async () => (await count()) === '1 / 4'), await count());
  check('goes to the first and marks it', (await until(inView)) === '3', [await inView(), await marks()]);
  if (process.env.SHOT) { await sleep(300); fs.writeFileSync(process.env.SHOT, Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')); }
  // Ink against mark: the dark pixels of the drawn page, and the box of the highlight.
  const fit = () => ev(`(() => { const r = [...CSS.highlights.get('pdf-find-current')][0], a = r.getBoundingClientRect(), w = r.startContainer.parentElement.closest('.pdf-page-wrap'), c = w.querySelector('canvas'), b = c.getBoundingClientRect(), k = c.width / b.width;
    const m = 14, x0 = Math.max(0, (a.left - b.left - m) * k | 0), y0 = Math.max(0, (a.top - b.top - m) * k | 0), W = (a.width + 2 * m) * k | 0, H = (a.height + 2 * m) * k | 0, d = c.getContext('2d').getImageData(x0, y0, W, H).data;
    let l = 1e9, t = 1e9, R = 0, B = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4] < 120) { l = Math.min(l, x); R = Math.max(R, x); t = Math.min(t, y); B = Math.max(B, y); }
    return { left: l / k - m, right: a.width + m - R / k, top: t / k - m, bottom: a.height + m - B / k, w: a.width, h: a.height }; })()`);
  await search('Pagina 3'); await until(async () => (await marks())[1][0] === 'Pagina 3');
  const f1 = await fit(); check('the mark covers the printed words', Math.abs(f1.left) < 4 && Math.abs(f1.right) < 4 && f1.top > -1 && f1.top < 12 && f1.bottom > -2 && f1.bottom < 12, f1);
  await search('TRATTAMENTO dei'); await until(async () => (await count()) === '1 / 4');
  await key('Enter', 'Enter', 13); check('Enter: the next, ten pages on', await until(async () => (await inView()) === '13') && (await count()) === '2 / 4', [await inView(), await count()]);
  await key('Enter', 'Enter', 13, 8); await key('Enter', 'Enter', 13, 8);
  check('Shift+Enter goes back, and round to the last', await until(async () => (await inView()) === '33') && (await count()) === '4 / 4', [await inView(), await count()]);
  await ev(`setPdfZoom(1.5)`); await key('Enter', 'Enter', 13);
  check('still marked after a zoom', await until(async () => (await inView()) === '3'), [await inView(), await marks()]);
  await ev(`setPdfZoom(0.8)`); check('a zoom alone stays on the match', await until(async () => (await inView()) === '3' && (await ev(`_pdfZoom`)) === 0.8), await inView());
  await search('dati personali'); check('across two lines', await until(async () => (await count()) === '1 / 4' && (await marks())[1][0]?.replace(/\s+/g, ' ').startsWith('dati')), [await count(), await marks()]);
  await search('(art. 13)'); check('signs are just signs', await until(async () => (await marks())[1][0] === '(art. 13)'), await marks());
  await search('zzz'); check('nothing found: 0 / 0, no marks', await until(async () => (await count()) === '0 / 0') && (await marks()).flat().length === 0, await count());
  await search('Pagina'); await until(async () => (await count()) === '1 / 40' || /\/ 40$/.test(await count()));
  await key('Escape', 'Escape', 27);
  check('Esc closes and wipes the marks', (await marks()).flat().length === 0 && await ev(`document.getElementById('pdf-search-bar').style.display === 'none'`));
  await openPdf('girata'); await ev(`document.getElementById('btn-pdf-search').click()`); await type('girata di lato');
  await until(async () => (await marks())[1].length === 1); const f2 = await fit();
  check('on a page turned on its side too', f2.h > f2.w * 3 && Math.abs(f2.top) < 5 && Math.abs(f2.bottom) < 5 && f2.left > -2 && f2.right > -2, f2);
  const toast = () => ev(`/scan/i.test(document.getElementById('amelie-toast')?.textContent || '')`), wipe = () => ev(`document.getElementById('amelie-toast')?.remove()`);
  await wipe(); await openPdf('logo'); await lens(); await type('assente'); await until(async () => (await count()) === '0 / 0'); await sleep(700);
  check('a word that is not there, in a PDF with text: no scan warning', !(await toast()), await count());
  await openPdf('foto'); await lens(); await type('assente'); check('a scan with something written over it says so', await until(toast), await count());
  await ev(`document.getElementById('pdf-search-input').value = ''`); await type('torino'); check('and what was written over it is found', await until(async () => (await count()) === '1 / 1'), await count());
  await wipe(); await openPdf('scan'); await ev(`document.getElementById('btn-pdf-search').click()`); await type('ciao');
  check('a PDF of pictures says it has no text', await until(() => ev(`/scan/i.test(document.getElementById('amelie-toast')?.textContent || '')`)), await ev(`document.getElementById('amelie-toast')?.textContent`));
  await openPdf('lungo'); check('another PDF starts clean', await ev(`document.getElementById('pdf-search-bar').style.display === 'none' && !_pdfDirty`));
  check('the PDF is untouched', before.equals(fs.readFileSync(`${VAULT}/attachments/pdf/lungo.pdf`)));
  check('no errors in the page', errors.length === 0, errors);
} catch (e) { check('run', false, e.stack); } finally { stop(); await sleep(300); fs.rmSync(HOME, { recursive: true, force: true }); }
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
