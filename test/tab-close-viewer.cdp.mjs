// PDFs share one viewer, recordings one player. Closing a tab in the background must not take the
// document or the sound away from the tab on screen. run: npm run test:tabviewer
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { spawn } from 'node:child_process'; import { createRequire } from 'node:module';
const { PDFDocument, StandardFonts } = createRequire(import.meta.url)('pdf-lib');
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), PORT = +(process.env.PORT || 9740), H = `/tmp/amelie-shared-${PORT}`, V = `${H}/vault/notes`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.rmSync(H, { recursive: true, force: true }); for (const d of ['Work/Northwind', 'Homelab']) fs.mkdirSync(`${V}/${d}`, { recursive: true }); fs.mkdirSync(`${H}/.local/share/amelie`, { recursive: true });
const names = []; for (let i = 0; i < 23; i++) names.push(`${i % 2 ? 'Homelab' : 'Work/Northwind'}/${['Production servers', 'Backup plan', 'Firewall rules', 'Meeting notes', 'Invoices'][i % 5]} ${String(i).padStart(2, '0')}`);
names.push('Homelab/Doppione', 'Work/Northwind/Doppione'); for (const n of names) fs.writeFileSync(`${V}/${n}.md`, `# ${n}\n\ntesto\n`);
fs.writeFileSync(`${V}/Homelab/hello.py`, 'print(1)\n');
fs.writeFileSync(`${H}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: `${H}/vault`, encryption: { enabled: false } })); fs.writeFileSync(`${H}/.local/share/amelie/settings.json`, JSON.stringify({ language: 'en', autoSaveSeconds: 600, sync: { enabled: false } }));
fs.mkdirSync(`${H}/vault/attachments/audio`, { recursive: true });
for (const n of ['uno', 'due', 'tre']) { const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.Helvetica); for (let i = 1; i <= 40; i++) d.addPage([595, 842]).drawText(`${n} pagina ${i}`, { x: 60, y: 700, size: 40, font: f }); fs.writeFileSync(`${H}/vault/attachments/${n}.pdf`, await d.save()); }
for (const [n, hz] of [['la', 440], ['mi', 660]]) { const N = 8000 * 30, b = Buffer.alloc(44 + N, 128); b.write('RIFF'); b.writeUInt32LE(36 + N, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(N, 40); for (let i = 0; i < N; i++) b[44 + i] = 128 + 60 * Math.sin(i * hz * 2 * Math.PI / 8000); fs.writeFileSync(`${H}/vault/attachments/audio/${n}.wav`, b); }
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
  const until = async (f, ms = 8000) => { const e = Date.now() + ms; for (;;) { const v = await f(); if (v || Date.now() > e) return v; await sleep(120); } };
  const node = (f) => `flattenTree(state.notes).find((x) => (x.attachmentName || x.path || '').endsWith('${f}'))`;
  await until(() => ev(`!!${node('uno.pdf')} && !!${node('mi.wav')}`));
  const openPdf = async (n) => { await ev(`openPdfFile(${node(n + '.pdf')})`); await until(() => ev(`!!_pdfDoc && _pdfAttName.includes('${n}') && document.querySelectorAll('.pdf-page-wrap').length === 40`)); };
  // A page never drawn before: it can only appear if the document is still there.
  const draws = async (p) => { return await until(() => ev(`(() => { document.querySelector('.pdf-page-wrap[data-page="${p}"]')?.scrollIntoView(); const c = document.querySelector('.pdf-page-wrap[data-page="${p}"] canvas'); if (!c || !c.width) return false; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < d.length; i += 4) if (d[i + 3] && d[i] < 90) return true; return false; })()`), 5000) === true; };
  const idx = (f) => ev(`tabs.findIndex((t) => (t.attachmentName || '').endsWith('${f}'))`), names2 = () => ev(`tabs.map((t) => t.name).join()`);
  await openPdf('uno'); await openPdf('due'); await openPdf('tre'); check('three PDFs in three tabs, the last one draws', await draws(8), await names2());
  await ev(`closeTab(${await idx('uno.pdf')})`); await sleep(300);
  check('closing the tab of another PDF: the one on screen goes on drawing its pages', await draws(20)); check('and can still be searched', await ev(`(async () => { const p = await _pdfDoc.getPage(33); return (await p.getTextContent()).items.map((i) => i.str).join(''); })()`) === 'tre pagina 33');
  await ev(`closeOtherTabs(tabs[activeTabIdx])`); await sleep(400); check('"Close the others": same', await ev('tabs.length') === 1 && await draws(30), await names2());
  await openPdf('due'); await ev(`closeTab(activeTabIdx)`); await until(() => ev(`!!_pdfDoc && _pdfAttName.includes('tre') && document.querySelectorAll('.pdf-page-wrap').length === 40`)); check('closing the PDF on screen goes back to the other one, drawn', await draws(12), await names2());
  await ev(`openTab(flattenTree(state.notes).find((x) => x.path === 'Homelab/Doppione.md'))`); await sleep(400); await ev(`closeTab(${await idx('tre.pdf')})`); await sleep(300); check('no PDF tab left: its memory is let go', await ev(`_pdfDoc === null`));
  await ev(`openMediaFile(${node('la.wav')})`); await sleep(500); await ev(`openMediaFile(${node('mi.wav')})`); await sleep(600);
  const two = await ev(`tabs.filter((t) => t.type === 'audio').length`); check('two recordings in two tabs', two === 2, await names2());
  await ev(`(async () => { const a = document.getElementById('audio-view-content'); a.muted = true; try { await a.play(); } catch {} })()`); await sleep(500);
  await ev(`closeTab(${await idx('la.wav')})`); await sleep(300); const t0 = await ev(`document.getElementById('audio-view-content').currentTime`); await sleep(700);
  check('closing the other recording does not stop the one playing', await ev(`(() => { const a = document.getElementById('audio-view-content'); return !a.paused && a.currentTime > ${t0}; })()`), [t0, await ev(`document.getElementById('audio-view-content').currentSrc`)]);
  await ev(`closeTab(${await idx('mi.wav')})`); await sleep(300); check('closing the one playing stops it', await ev(`(() => { const a = document.getElementById('audio-view-content'); return a.paused && !a.getAttribute('src'); })()`));
  check('no errors in the page', errs.length === 0, errs);
} catch (e) { check('run', false, e.stack); }
stop(); await sleep(300); fs.rmSync(H, { recursive: true, force: true }); console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
