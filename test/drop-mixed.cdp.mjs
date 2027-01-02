// Files dropped from the file manager, several kinds at once, on the list and on the note:
// everything that can come in does, once; nothing already there is replaced; what is refused
// is named (02/01/2027: a dropped note silently replaced the one with the same name).
// run: node test/drop-mixed.cdp.mjs   (APP=<unpacked binary>, PORT=)
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { spawn } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), PORT = +(process.env.PORT || 9820), H = `/tmp/amelie-dropall-${PORT}`, V = `${H}/vault`, N = `${V}/notes`, S = `${H}/.local/share/amelie`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); fs.rmSync(H, { recursive: true, force: true }); fs.mkdirSync(N, { recursive: true }); fs.mkdirSync(S, { recursive: true });
fs.writeFileSync(`${S}/amelie.json`, JSON.stringify({ vaultPath: V, encryption: { enabled: false } })); fs.writeFileSync(`${S}/settings.json`, '{}');
const put = (p, d) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, d); }, Q = `${H}/da fuori`;
put(`${N}/diario.md`, 'RADICE\n'); put(`${N}/Lavoro/diario.md`, 'MIO\n'); put(`${N}/Lavoro/s.draw`, '{"type":"excalidraw","version":2,"elements":[],"appState":{"mio":1},"files":{}}');
const PNG = (n) => Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), Buffer.from('n' + n)]);
const PDF = (n) => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n%${n}\ntrailer<</Root 1 0 R>>\n%%EOF\n`);
put(`${Q}/diario.md`, 'ALTRO\n'); put(`${Q}/s.draw`, '{"type":"excalidraw","version":2,"elements":[],"appState":{"altro":1},"files":{}}');
put(`${Q}/foto.png`, PNG(1)); put(`${Q}/foto2.png`, PNG(2)); put(`${Q}/foto3.png`, PNG(3)); put(`${Q}/mista.md`, 'mista\n'); put(`${Q}/mista2.md`, 'mista2\n'); put(`${Q}/modulo.pdf`, PDF(1)); put(`${Q}/modulo2.pdf`, PDF(2));
put(`${Q}/archivio.zip`, 'PK\x03\x04x'); put(`${Q}/Viaggi/Roma.md`, 'roma\n'); put(`${Q}/fuori.md`, 'fuori\n');
const D = 400 + (PORT % 200), X = spawn('Xvfb', [`:${D}`, '-screen', '0', '1280x860x24'], { stdio: 'ignore' }); await sleep(700);
const env = { ...process.env, HOME: H, DISPLAY: `:${D}`, WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11', DBUS_SESSION_BUS_ADDRESS: 'disabled:', AMELIE_TEST: '1' }; delete env.XDG_CONFIG_HOME; delete env.ELECTRON_RUN_AS_NODE;
const app = spawn(process.env.APP || `${REPO}/node_modules/electron/dist/electron`, [...(process.env.APP ? [] : [REPO]), `--inspect=${PORT + 100}`, `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic', '--ozone-platform=x11'], { env, stdio: 'ignore', detached: true });
const stop = () => { try { process.kill(-app.pid, 'SIGKILL'); } catch {} X.kill(); }; process.on('exit', stop); setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 85000).unref();
let bad = 0, n = 0; const check = (name, ok, d) => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : '  ' + JSON.stringify(d)}`); };
const dial = async (port, pick) => { let t; for (let i = 0; i < 100 && !t; i++) { await sleep(200); try { t = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(pick); } catch {} }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; }); let id = 0; const w = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); w.get(m.id)?.(m.result || {}); };
  const send = (method, params = {}) => new Promise((r) => { w.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  return { send, ev: async (x) => { const r = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true }); return r.exceptionDetails ? 'ERR ' + r.exceptionDetails.exception?.description?.slice(0, 300) : r.result?.value; } }; };
const until = async (f, ms = 8000) => { for (let i = 0; i < ms / 150; i++) { const v = await f(); if (v && !String(v).startsWith('ERR')) return v; await sleep(150); } return false; };
const cfg = () => JSON.parse(fs.readFileSync(`${S}/settings.json`, 'utf8'));
try {
  const { ev, send } = await dial(PORT, (x) => /index\.html/.test(x.url)), main = await dial(PORT + 100, () => true);
  await until(() => ev(`!document.documentElement.hasAttribute('data-booting') && flattenTree(state.notes).length >= 3`)); await ev(`document.getElementById('amelie-firstrun')?.remove()`);
  await ev(`state.openFolders.add('Lavoro'); renderTree(); window.__said = []; { const o = showToast; showToast = function (t, ...r) { window.__said.push(String(t)); return o.call(this, t, ...r); }; } void 0`);
  const notes = () => fs.readdirSync(N, { recursive: true }).filter((f) => /\.(md|draw)$/.test(f)).sort(), rd = (p) => { try { return fs.readFileSync(`${N}/${p}`, 'utf8'); } catch { return ''; } };
  const atts = () => (fs.existsSync(`${V}/attachments`) ? fs.readdirSync(`${V}/attachments`, { recursive: true }) : []).filter((f) => /\.\w+$/.test(f)).map((f) => path.basename(f)).sort();
  const spot = async (js) => JSON.parse(await ev(`(() => { const r = (${js}).getBoundingClientRect(); return JSON.stringify([r.x + r.width / 2, r.y + Math.min(r.height / 2, 200)]); })()`));
  const LIST = `[...document.querySelectorAll('.tree-folder')].find((e) => e.dataset.folder === 'Lavoro')`, NOTE = `document.querySelector('#editor-container .cm-content')`;
  // The browser's own drag: real files from the disk, with their paths.
  const drop = async (to, ...names) => { await ev(`window.__said.length = 0`); const [x, y] = await spot(to), data = { items: [], files: names.map((n) => `${Q}/${n}`), dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) { await send('Input.dispatchDragEvent', { type, x, y, data }); await sleep(60); } await sleep(1500); return ev(`window.__said.join(' | ')`); };
  const edit = async () => { await ev(`openNote(flattenTree(state.notes).find((x) => x.path === 'Lavoro/diario.md')).then(() => setViewMode('edit'))`); await sleep(600); };
  let r = await drop(LIST, 'diario.md'); check('list: a note with the same name never replaces the one there', rd('Lavoro/diario.md').includes('MIO') && rd('Lavoro/diario-1.md').includes('ALTRO'), [r, notes(), rd('Lavoro/diario.md')]);
  r = await drop(LIST, 's.draw'); check('list: nor does a drawing', rd('Lavoro/s.draw').includes('mio') && rd('Lavoro/s-1.draw').includes('altro'), [r, notes()]);
  r = await drop(LIST, 'foto.png', 'mista.md'); check('list: a photo and a note together: both come in', atts().includes('foto.png') && rd('Lavoro/mista.md').includes('mista'), [r, notes(), atts()]); check('and the message names both', / · /.test(r), r);
  r = await drop(LIST, 'foto2.png', 'modulo.pdf'); check('list: a photo and a PDF together: both', atts().includes('foto2.png') && atts().includes('modulo.pdf'), [r, atts()]);
  check('each once, in the folder they were dropped on', await ev(`(() => { const f = state.notes.find((n) => n.path === 'Lavoro' || n.name === 'Lavoro'), all = flattenTree(state.notes), c = (x) => flattenTree(f.children).filter((n) => n.name.startsWith(x)).length === 1 && all.filter((n) => n.name.startsWith(x)).length === 1; return c('foto.png') && c('foto2.png') && c('modulo.pdf'); })()`));
  r = await drop(LIST, 'archivio.zip'); check('list: a zip is refused, by name', /archivio\.zip/.test(r) && !atts().some((f) => /zip/.test(f)), r);
  r = await drop(LIST, 'archivio.zip', 'fuori.md'); check('list: a zip with a note: the note comes in, the zip is named', /archivio\.zip/.test(r) && rd('Lavoro/fuori.md').includes('fuori'), [r, notes()]);
  fs.writeFileSync(`${Q}/fuori.md`, 'fuori2\n'); r = await drop(LIST, 'Viaggi', 'fuori.md'); check('list: a folder and a loose note: both', rd('Lavoro/Viaggi/Roma.md').includes('roma') && rd('Lavoro/fuori-1.md').includes('fuori2'), [r, notes()]);
  await edit(); let n0 = notes().length; r = await drop(NOTE, 'diario.md'); check('editor: one note dropped is ONE new note, and the old one stays', notes().length === n0 + 1 && rd('diario.md').includes('RADICE') && rd('diario-1.md').includes('ALTRO') && /MIO/.test(rd('Lavoro/diario.md')) && !/ALTRO/.test(rd('Lavoro/diario.md')), [r, notes(), rd('diario.md')]);
  await edit(); let t0 = await ev('tabs.length'); r = await drop(NOTE, 'modulo2.pdf'); check('editor: a PDF is a link in the note, no tab opens by itself', atts().filter((f) => /^modulo2/.test(f)).length === 1 && await ev('tabs.length') === t0 && (await ev('editor.value')).match(/modulo2/g)?.length === 1, [r, atts(), await ev('tabs.length'), t0, await ev('editor.value')]);
  await edit(); n0 = notes().length; r = await drop(NOTE, 'foto3.png', 'mista2.md'); check('editor: a photo and a note: photo in the text, note among the notes, once each', /foto3/.test(await ev('editor.value')) && notes().length === n0 + 1 && rd('mista2.md').includes('mista2'), [r, notes(), await ev('editor.value')]);
  await edit(); r = await drop(NOTE, 'archivio.zip'); check('editor: a zip is refused and said', r.length > 0 && !/zip/.test(await ev('editor.value')), [r, await ev('editor.value')]);
  await edit(); n0 = notes().length; r = await drop(NOTE, 's.draw'); check('editor: a drawing comes in once', notes().length === n0 + 1, [r, notes()]);
} catch (e) { bad++; console.log('BROKEN', e.stack); } finally { stop(); await sleep(300); fs.rmSync(H, { recursive: true, force: true }); }
console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
