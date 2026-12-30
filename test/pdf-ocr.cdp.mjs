// Searching in a scanned PDF: the words are read from the picture (src/main/ocr.js), marked, kept, encrypted with the vault.
// Drives the real app with real keys. (needs xvfb-run; PORT=, APP=<unpacked binary>, SHOT=<png>)
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { spawn, execSync, execFileSync } from 'node:child_process';
const REPO = process.cwd(), APP = process.env.APP || '', PORT = Number(process.env.PORT) || 9441;
const HOME = `/tmp/amelie-pdfocr-test-${PORT}`, VAULT = `${HOME}/vault`, N = `${VAULT}/notes`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); } catch { console.log('SKIP: no xvfb-run'); process.exit(0); }
try { execSync('command -v pdftoppm', { stdio: 'ignore' }); } catch { console.log('SKIP: no pdftoppm'); process.exit(0); }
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
// Scans: pages written, turned into pictures, and put in a PDF as pictures only.
const written = async (pages) => { const d = await PDFDocument.create(), font = await d.embedFont(StandardFonts.Helvetica); for (const lines of pages) { const p = d.addPage([595, 842]); lines.forEach((t, i) => p.drawText(t, { x: 60, y: 700 - i * 60, size: 14, font })); } return d.save(); };
const scan = async (name, pages, over) => {
  fs.writeFileSync(`${HOME}/w.pdf`, await written(pages)); execFileSync('pdftoppm', ['-r', '150', '-gray', '-png', `${HOME}/w.pdf`, `${HOME}/w`]);
  const d = await PDFDocument.create(); for (const f of fs.readdirSync(HOME).filter((x) => /^w-?\d*\.png$/.test(x)).sort()) { const p = d.addPage([595, 842]); p.drawImage(await d.embedPng(fs.readFileSync(`${HOME}/${f}`)), { x: 0, y: 0, width: 595, height: 842 }); fs.rmSync(`${HOME}/${f}`); await over?.(d, p); }
  fs.writeFileSync(`${VAULT}/attachments/pdf/${name}.pdf`, await d.save()); };
const { degrees } = createRequire(import.meta.url)('pdf-lib');
await scan('modulo', [['Accredito su conto corrente', 'codice Iban del cliente', 'codice Bic della banca'], ['Una pagina senza la parola'], ['Fine: codice fiscale']], async (d, p) => { if (d.getPageCount() === 2) p.drawText('Nichelino', { x: 60, y: 300, size: 14, font: await d.embedFont(StandardFonts.Helvetica) }); });
await scan('girato', [['Documento girato di lato']], (d, p) => p.setRotation(degrees(90)));
await scan('lunghissimo', Array.from({ length: 12 }, (_, i) => [`Foglio ${i + 1}`, 'riga di prova con testo stampato', i === 11 ? 'parola nascosta: girasole' : 'niente']));
fs.writeFileSync(`${VAULT}/attachments/pdf/testo.pdf`, await written([['Un PDF normale con codice']]));
let real = 0; for (const f of (process.env.REAL || '').split('\n').filter(Boolean)) fs.copyFileSync(f, `${VAULT}/attachments/pdf/vero${++real}.pdf`);
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));
const bin = APP || `${REPO}/node_modules/electron/dist/electron`;
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', bin, ...(APP ? [] : ['.']), `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11', '--disable-gpu'],
  { cwd: REPO, env: { ...process.env, HOME, AMELIE_TEST: '1', ELECTRON_RUN_AS_NODE: undefined, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', DBUS_SESSION_BUS_ADDRESS: 'disabled:' }, detached: true, stdio: 'ignore' });
const stop = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
setTimeout(() => { console.error('TIMEOUT'); stop(); process.exit(2); }, 100000);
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


  const OCR = `${VAULT}/.amelie-ocr`, kept = () => { try { return fs.readdirSync(OCR); } catch { return []; } };
  const openPdf = async (n) => { await ev(`document.getElementById('amelie-toast')?.remove(); openPdfFile(flattenTree(state.notes).find((x) => x.attachmentName === 'pdf/${n}.pdf' || x.attachmentName === '${n}.pdf'))`); await until(() => ev(`!!_pdfDoc && _pdfAttName.includes('${n}') && !!document.querySelector('#pdf-embed .textLayer')`)); await sleep(200); await ev(`document.getElementById('pdf-search-bar').style.display === 'flex' || document.getElementById('btn-pdf-search').click()`); };
  const count = () => ev(`document.getElementById('pdf-search-count').textContent`);
  const cur = () => ev(`(() => { const r = [...CSS.highlights.get('pdf-find-current')][0]; if (!r) return null; const a = r.getBoundingClientRect(), b = document.getElementById('pdf-embed').getBoundingClientRect(); return { t: String(r), page: +r.startContainer.parentElement.closest('.pdf-page-wrap').dataset.page, seen: a.width > 5 && a.top >= b.top && a.bottom <= b.bottom }; })()`);
  const search = async (q) => { await ev(`document.getElementById('pdf-search-input').value = ''; document.getElementById('pdf-search-input').focus()`); await type(q); };
  const toast = () => ev(`document.getElementById('amelie-toast')?.textContent || ''`);
  const done = async (c, ms = 15000) => { await until(async () => (await count()) === c, ms); return (await count()) === c; };
  const fit = () => ev(`(() => { const r = [...CSS.highlights.get('pdf-find-current')][0], a = r.getBoundingClientRect(), w = r.startContainer.parentElement.closest('.pdf-page-wrap'), c = w.querySelector('canvas'), b = c.getBoundingClientRect(), k = c.width / b.width, m = 5;
    const x0 = Math.max(0, (a.left - b.left - m) * k | 0), y0 = Math.max(0, (a.top - b.top - m) * k | 0), W = (a.width + 2 * m) * k | 0, H = (a.height + 2 * m) * k | 0, d = c.getContext('2d').getImageData(x0, y0, W, H).data;
    let l = 1e9, t = 1e9, R = 0, B = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4] < 120) { l = Math.min(l, x); R = Math.max(R, x); t = Math.min(t, y); B = Math.max(B, y); }
    return [l / k - m, a.width + m - R / k, t / k - m, a.height + m - B / k, a.width, a.height].map((v) => Math.round(v * 10) / 10); })()`);

  const before = fs.readFileSync(`${VAULT}/attachments/pdf/modulo.pdf`);
  await openPdf('modulo'); await type('cod');
  check('words in the picture are found: 3, on two pages', await done('1 / 3'), await count());
  check('the first is marked, in view', await until(async () => (await cur())?.seen) && (await cur()).t === 'cod' && (await cur()).page === 1, await cur());
  if (process.env.SHOT) { await sleep(300); fs.writeFileSync(process.env.SHOT, Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')); }
  await search('codice'); await done('1 / 3'); await until(async () => (await cur())?.t === 'codice'); const f1 = await fit();
  check('the mark covers the printed word', f1.slice(0, 4).every((v) => Math.abs(v) < 5) && f1[4] > 30, f1);
  await key('Enter', 'Enter', 13); await key('Enter', 'Enter', 13);
  check('Enter goes on to page 3', await until(async () => { const c = await cur(); return c?.page === 3 && c.seen; }), await cur());
  await ev(`setPdfZoom(1.5)`); check('still marked after a zoom', await until(async () => { const c = await cur(); return c?.page === 3 && c.seen; }), await cur());
  await search('nichelino'); check('typed over the scan: found once, not twice', await done('1 / 1') && await sleep(500).then(count) === '1 / 1', await count());
  await search('iban del cliente'); check('more words together', await done('1 / 1'), await count());
  await search('zzz'); check('not there: says it is a scan, read as well as it can', await until(async () => /scan.*may not/i.test(await toast())), [await toast(), await count()]);
  await ev(`document.getElementById('pdf-embed').scrollTop = 0`); await until(() => ev(`!!document.querySelector('.pdf-page-wrap[data-page="1"] .pdf-ocr-layer')`));
  check('selecting copies the words', /codice Iban/.test(await ev(`(() => { const l = document.querySelector('.pdf-page-wrap[data-page="1"] .pdf-ocr-layer'); if (!l) return 'none'; const s = getSelection(); s.selectAllChildren(l); const t = s.toString(); s.removeAllRanges(); return t; })()`)));
  check('kept for next time, readable only by the user', kept().length === 3 && kept().every((f) => /^[0-9a-f]{64}-\d+\.json$/.test(f)) && (fs.statSync(`${OCR}/${kept()[0]}`).mode & 0o77) === 0, kept());
  await openPdf('testo'); await search('codice'); check('a PDF with text: as before, nothing read', await done('1 / 1') && kept().length === 3, [await count(), kept()]);
  await openPdf('modulo'); const t0 = Date.now(); await search('fiscale'); await done('1 / 1'); check(`opened again: found at once (${Date.now() - t0} ms)`, (await count()) === '1 / 1' && Date.now() - t0 < 1500);
  await openPdf('girato'); await search('girato'); await done('1 / 1'); await until(async () => (await cur())?.t === 'girato'); const f2 = await fit(); console.log('      turned page', JSON.stringify(f2), await count());
  check('a turned page does no harm', /^(1 \/ 1|0 \/ 0)$/.test(await count()));
  await openPdf('lunghissimo'); await ev(`window.__gap = 0; (() => { let l = performance.now(); const t = () => { const n = performance.now(); __gap = Math.max(__gap, n - l); l = n; __on && setTimeout(t, 10); }; window.__on = true; t(); })()`);
  const t1 = Date.now(); await search('gira'); const said = await until(async () => /Reading/.test(await count()) && count(), 4000); await sleep(400); await type('sole');
  check('12 pages: says it is reading', !!said, await count()); await until(async () => /^1 \/ 1$/.test(await count()), 25000);
  const gap = await ev(`(__on = false, Math.round(__gap))`); check(`changing the word halfway loses nothing: the last page is found (${Date.now() - t1} ms, window stuck ${gap} ms at most)`, (await count()) === '1 / 1' && gap < 400, [await count(), gap]);
  for (let i = 1; i <= real; i++) { await openPdf('vero' + i); const t = Date.now(); await search('cod'); await until(async () => { const c = await count(); return /^\d+ \/ \d+$/.test(c) && (c !== '0 / 0' || Date.now() - t > 6000); }, 9000); await sleep(1200); console.log(`      real scan ${i}: ${await count()} in ${Date.now() - t - 1200} ms`, JSON.stringify(await cur())); if (process.env.SHOT) fs.writeFileSync(process.env.SHOT.replace('.png', `-vero${i}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64')); }
  const untouched = before.equals(fs.readFileSync(`${VAULT}/attachments/pdf/modulo.pdf`));
  const enc = await ev(`inkwell.vault.enableEncryption('prova-prova-1')`);
  check('vault encrypted: what was read in clear is gone', enc?.ok && !kept().some((f) => f.endsWith('.json')), [enc, kept()]);
  await openPdf('modulo'); await search('cod'); await done('1 / 3');
  check('read again, and kept encrypted', (await count()) === '1 / 3' && kept().length === 3 && kept().every((f) => f.endsWith('.enc')) && !/codice/i.test(fs.readFileSync(`${OCR}/${kept()[0]}`, 'latin1')), [await count(), kept()]);
  check('the PDF is untouched', untouched);
  check('no errors in the page', errors.length === 0, errors);
} catch (e) { check('run', false, e.stack); } finally { stop(); await sleep(300); fs.rmSync(HOME, { recursive: true, force: true }); }
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
