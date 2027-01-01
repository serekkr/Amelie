// The dates under the title: kept by a restore, filled in for a file just imported. run: npm run test:dates
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { spawn } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), PORT = +(process.env.PORT || 9785), H = `/tmp/amelie-dates-${PORT}`, V = `${H}/vault/notes/Work`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  fs.writeFileSync(`${V}/nuova.md`, '---\ncreated: 2026-11-03 10:15\nmodified: 2026-11-03 10:15\n---\n\n# nuova\n\nuno due tre quattro cinque sei sette otto nove dieci undici\n');
  await ev(`loadTree()`); await sleep(500); const d = () => ev(`document.getElementById('meta-created-line').textContent`), F = () => fs.readFileSync(`${V}/nuova.md`, 'utf8');
  await ev(`openTab(_findNode('Work/nuova.md'))`); await sleep(400); const d0 = await d();
  await ev(`inkwell.writeNote('Work/nuova.md', '# nuova\\n')`); await ev(`refreshOpenNotesFromDisk(['Work/nuova.md'])`); await sleep(300); const cut = !/undici/.test(F());
  await ev(`openVersions(_findNode('Work/nuova.md'))`); await sleep(500); await ev(`document.getElementById('versions-restore').click()`); await sleep(1200); const d1 = await d();
  check('restoring a version: the text is back, the created date stays', cut && d0 === d1 && /03\/11\/2026/.test(d1) && /undici/.test(F()), [d0, d1, cut, F()]);
  // A new note, written in five minutes later: "created" stays, "edited" moves.
  await ev(`createNewNote('Work')`); await sleep(900); const c0 = await d();
  await ev(`(() => { const now = Date.now; Date.now = () => now() + 300000; editor.value = 'ciao'; getActiveTab().isDirty = true; })()`); await ev(`saveCurrentNote()`); await sleep(500);
  const c1 = await d(), e1 = await ev(`document.getElementById('meta-edited-line').textContent`);
  check('a new note keeps its created date while it is written', /\d{2}:\d{2}/.test(c0) && c0 === c1 && e1 !== c1, [c0, c1, e1]);
  const pdf = '%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>';
  const p = `[document.getElementById('pdf-meta-created').textContent, document.getElementById('pdf-meta-edited').textContent].join()`;
  const p0 = await ev(`(async () => { const r = await inkwell.saveAttachment('pdf/nuovo.pdf', new TextEncoder().encode(${JSON.stringify(pdf)})); const nm = r?.name || 'pdf/nuovo.pdf'; openPdfFile({ name: 'nuovo.pdf', path: 'attachments/' + nm, attachmentName: nm }, true); await new Promise((r) => setTimeout(r, 30)); return ${p}; })()`);
  await ev(`loadTree()`); await sleep(1200); const p1 = await ev(p); check('a PDF just imported, opened before the list knows it, gets its dates', /—/.test(p0) && !/—/.test(p1), [p0, p1]);
} catch (e) { check('run', false, e.stack); }
stop(); await sleep(300); fs.rmSync(H, { recursive: true, force: true }); console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
