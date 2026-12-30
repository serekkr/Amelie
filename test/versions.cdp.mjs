// Previous versions: kept while you write, shown, restored, and the restore undone.
// Drives the real app with real keys. (needs xvfb-run; PORT=, APP=<unpacked binary>, SHOT=<png>)
import fs from 'node:fs';
import { spawn, execSync, execFileSync } from 'node:child_process';
const REPO = process.cwd(), APP = process.env.APP || '', PORT = Number(process.env.PORT) || 9439;
const HOME = `/tmp/amelie-versions-test-${PORT}`, VAULT = `${HOME}/vault`, N = `${VAULT}/notes`;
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
put('prove/node_modules/x/i.js', '1'); put('schizzo.draw', '{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}');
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

  const vers = (p) => ev(`window.inkwell.versions.list(${JSON.stringify(p)})`);
  const shown = () => ev(`[document.getElementById('versions-modal').style.display, document.querySelectorAll('.versions-row').length, document.getElementById('versions-text').textContent]`);
  const open = async (p) => { await ev(`openVersions(_findNode(${JSON.stringify(p)}))`); await sleep(100); };
  const noteType = async (t) => { await ev(`setViewMode('edit'); editor.focus(); editor.setSelectionRange(editor.value.length, editor.value.length)`); await type(t); await key('s', 'KeyS', 83, 2); };

  await click('nota.md');
  await open('nota.md');
  const s0 = await shown();
  check('a note never edited has none, and says so', s0[0] === 'flex' && s0[1] === 0 && s0[2].length > 20, s0);
  await key('Escape', 'Escape', 27);
  check('Esc closes', (await shown())[0] === 'none');
  await noteType('PRIMA'); await until(() => get('nota.md').includes('PRIMA'));
  await noteType('SECONDA'); await until(() => get('nota.md').includes('SECONDA'));
  check('two saves in a row, one version', (await vers('nota.md')).length === 1, await vers('nota.md'));
  await noteType('NONSALVATO');
  await ev(`(() => { const r = ${row('nota.md')}.getBoundingClientRect(); ${row('nota.md')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 20, clientY: r.top + 5 })); })()`);
  check('the entry is in the right-click menu', await ev(`document.getElementById('ctx-versions').offsetHeight > 0`));
  await ev(`document.getElementById('ctx-versions').click()`); await sleep(400);
  const s1 = await shown();
  check('the earlier text is shown, without the dates block', s1[1] === 1 && s1[2].includes('Una nota.') && !/PRIMA|created/.test(s1[2]), s1);
  if (process.env.SHOT) fs.writeFileSync(process.env.SHOT, Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'));
  await type('XYZ');
  await ev(`document.getElementById('versions-restore').click()`);
  check('restored on disk and on screen', await until(async () => !/PRIMA/.test(get('nota.md')) && !(await ev(`editor.value`)).includes('PRIMA')) && (await ev(`editor.value`)).includes('Una nota.'), get('nota.md'));
  check('typing over the window did not reach the note', !/XYZ/.test(get('nota.md')));
  check('created stays', get('nota.md').includes('created: 2026-09-01 10:00'), get('nota.md'));
  const v2 = await vers('nota.md');
  const newest = await ev(`window.inkwell.versions.read('nota.md', ${JSON.stringify(v2[0].id)})`);
  check('what was there is a version too, the last words included', v2.length === 2 && newest.includes('PRIMASECONDANONSALVATO'), [v2, newest]);
  await open('nota.md'); await ev(`document.getElementById('versions-restore').click()`);
  check('so the restore can be undone', await until(() => get('nota.md').includes('PRIMASECONDANONSALVATO')), get('nota.md'));
  await sleep(300); await noteType('POI');
  check('and the note goes on being edited', await until(() => get('nota.md').includes('NONSALVATOPOI') || get('nota.md').includes('POI')), get('nota.md'));

  await ev(`(async () => { await _applyRename(_findNode('nota.md'), 'diario'); })()`); const n = (await vers('diario.md')).length;
  check('renamed: its versions follow', n >= 2 && (await vers('nota.md')).length === 0, n);
  await ev(`moveManyInto(['diario.md'], 'prove')`);
  check('moved: they follow', (await vers('prove/diario.md')).length === n);
  await ev(`moveFolderOnDisk('prove', 'lavoro').then(() => loadTree())`);
  check('the folder renamed: they follow', (await vers('lavoro/diario.md')).length === n);

  await ev(`state.openFolders.add('lavoro'); loadTree()`); await sleep(200);
  const src = get('lavoro/hello.py');
  await click('lavoro/hello.py'); await caret(0); await type('# rotto\n'); await key('s', 'KeyS', 83, 2);
  await until(() => get('lavoro/hello.py').startsWith('# rotto'));
  await open('lavoro/hello.py'); await ev(`document.getElementById('versions-restore').click()`);
  check('a script comes back byte for byte, on screen too', await until(async () => get('lavoro/hello.py') === src && (await doc()) === src), get('lavoro/hello.py'));

  const D = (x) => `{"type":"excalidraw","version":2,"elements":[],"appState":{"viewBackgroundColor":"${x}"},"files":{}}`;
  await ev(`window.inkwell.writeNote('schizzo.draw', ${JSON.stringify(D('#111111'))})`);
  await open('schizzo.draw'); const s3 = await shown();
  check('a drawing is listed, without its code', s3[1] === 1 && !s3[2].includes('excalidraw'), s3);
  await ev(`document.getElementById('versions-restore').click()`);
  check('and restored', await until(() => !get('schizzo.draw').includes('#111111')), get('schizzo.draw'));

  const VD = `${VAULT}/.amelie-versions`, files = () => { try { return fs.readdirSync(VD, { recursive: true }).filter((f) => /\.ver/.test(f)); } catch { return []; } };
  check('kept beside the notes, never in the list', files().length > 3 && !(await rows()).some((r) => /\.ver|amelie-versions/.test(r)), files());
  await ev(`window.inkwell.enableEncryption ? window.inkwell.enableEncryption('prova-prova-1') : window.inkwell.vault.enableEncryption('prova-prova-1')`); 
  const enc = files();
  check('vault encrypted: so are they', enc.length > 3 && enc.every((f) => f.endsWith('.enc') && !/Una nota|print/.test(fs.readFileSync(`${VD}/${f}`, 'utf8'))), enc);
  const ve = await vers('lavoro/diario.md');
  check('and still readable here', /Una nota/.test(await ev(`window.inkwell.versions.read('lavoro/diario.md', ${JSON.stringify(ve[0].id)})`)), ve);
  await ev(`window.inkwell.disableEncryption ? window.inkwell.disableEncryption('prova-prova-1') : window.inkwell.vault.disableEncryption('prova-prova-1')`);
  check('decrypted again with it', files().length === enc.length && files().every((f) => f.endsWith('.ver')), files());

  check('no path out of the vault', /Invalid path/.test(await ev(`window.inkwell.versions.list('../../x.md').catch((e) => e.message)`)));
  const cfg = () => JSON.parse(fs.readFileSync(`${HOME}/.local/share/amelie/amelie.json`, 'utf8'));
  await ev(`refreshVersionsBox()`);
  const pick = (n) => ev(`(() => { const s = document.getElementById('versions-max'); s.value = '${n}'; s.dispatchEvent(new Event('change')); })()`);
  const asked = () => until(() => ev(`document.getElementById('confirm-modal').style.display === 'flex'`));
  const answer = async (yes) => { await asked(); await ev(`document.getElementById('confirm-modal-${yes ? 'ok' : 'cancel'}').click()`); await sleep(300); };
  check('50 unless changed; no button, no count', await ev(`document.getElementById('versions-max').value === '50' && !document.querySelector('#versions-box .btn-test, #versions-box small')`));
  const want = { it: ['Attiva versioning', 'Numero di versioni da tenere per ogni nota'], en: ['Enable versioning', 'Number of versions to keep for each note'], de: ['Versionierung aktivieren', 'Anzahl der Versionen pro Notiz'], es: ['Activar el versionado', 'Número de versiones que conservar por nota'],
    fr: ['Activer le versionnage', 'Nombre de versions à conserver par note'], pl: ['Włącz wersjonowanie', 'Liczba wersji przechowywanych dla każdej notatki'], ro: ['Activează versionarea', 'Numărul de versiuni păstrate pentru fiecare notă'] };
  const wrong = [];
  for (const [l, w] of Object.entries(want)) {
    await ev(`window.i18n.applyLanguage('${l}')`); await sleep(150);
    const got = await ev(`[window.i18n.t('versions.enable'), document.getElementById('versions-label').textContent].concat(window.i18n.t('versions.fewer_ask', { n: 5 }), window.i18n.t('versions.off_ask'), document.querySelector('#versions-box .enc-box-title').textContent)`);
    if (w.some((x, i) => x !== got[i]) || /[{}]|versions\./.test(got.join()) || !got[2].includes('5') || !got[4]) wrong.push([l, got]);
  }
  await ev(`window.i18n.applyLanguage('en')`); await sleep(150);
  check('right in all 7 languages, as soon as you switch', wrong.length === 0, wrong);
  await pick(100); check('more: no question', await until(() => cfg().versionsMax === 100), cfg());
  await sleep(200); await pick(100); await sleep(400); check('the same number again: no question', await ev(`getComputedStyle(document.getElementById('confirm-modal')).display === 'none'`));
  await sleep(200); await pick(5); await answer(false);
  check('fewer: asked first, and "no" changes nothing', cfg().versionsMax === 100 && await ev(`document.getElementById('versions-max').value`) === '100', cfg());
  await pick(5); await answer(true);
  check('"yes" sets it; the rest of the settings stay', await until(() => cfg().versionsMax === 5) && cfg().vaultPath === VAULT && files().length > 3, cfg());
  await ev(`document.getElementById('versions-max').value = '50'`); await ev(`refreshVersionsBox()`);
  check('opened again: the number chosen is still there', await ev(`document.getElementById('versions-max').value`) === '5');
  const toggle = () => ev(`document.getElementById('cfg-versions').click()`), kept = files().length;
  await toggle(); await asked(); const said = await ev(`document.getElementById('confirm-modal-msg').textContent`); await answer(false);
  check('off: warns that the versions go; "no" leaves it on, with all of them', /^Disabling versioning will remove all the versions/.test(said) && cfg().versions !== false && files().length === kept && await ev(`document.getElementById('cfg-versions').checked && document.querySelector('.dark-select[data-for="versions-max"]').style.display !== 'none'`), said);
  await ev(`document.querySelector('#btn-settings, #btn-open-settings, [data-i18n-title="toolbar.settings"]').click()`); await sleep(500);
  await ev(`document.querySelector('[data-tab="vault"], [data-tab="tab-vault"]').click()`); await sleep(400);
  const tall = [];
  for (const l of [...Object.keys(want), 'en']) {
    await ev(`window.i18n.applyLanguage('${l}')`); await sleep(150);
    const m = await ev(`(() => { let e = document.getElementById('versions-box'); while (e && !/auto|scroll/.test(getComputedStyle(e).overflowY)) e = e.parentElement; const h = (x) => x.getBoundingClientRect().height, enc = document.getElementById('sec-enc-icon').closest('.enc-box'); return { lang: '${l}', need: e.scrollHeight, have: e.clientHeight, versions: h(document.getElementById('versions-box')), encryption: h(enc) }; })()`);
    if (m.need > m.have || Math.abs(m.versions - m.encryption) > 1.5) tall.push(m);
  }
  check('Settings → Vault: all in the window without scrolling, the box as tall as Encryption, in 7 languages', tall.length === 0, tall);
  const pos = await ev(`(() => { const r = (e) => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, right: b.right, mid: b.top + b.height / 2 }; }, q = (x) => document.querySelector(x), t = (id) => document.getElementById(id).closest('.toggle'); return { box: r(q('#versions-box')), num: r(q('.dark-select[data-for="versions-max"]')), sw: r(t('cfg-versions')), enc: r(t('cfg-encryption-toggle').closest('.enc-box')), encSw: r(t('cfg-encryption-toggle')) }; })()`);
  check('no Enabled/Disabled text: the number is under the switch, inside the box, on the same right edge', await ev(`!document.querySelector('.enc-box-status')`) && pos.sw.top - pos.box.top >= 6 && pos.num.top - pos.sw.bottom >= 8 && await ev(`(() => { const x = (c) => document.querySelector('.dark-select[data-for="versions-max"] ' + c).getBoundingClientRect(); return x('.kc-sel-caret').right <= x('.kc-sel-txt').left; })()`) && pos.box.bottom - pos.num.bottom >= 5 && Math.abs(pos.num.right - pos.sw.right) <= 1 && Math.abs(pos.enc.mid - pos.encSw.mid) <= 2, pos);
  // The list is Amelie's own, not the system's blue one: opened and used with the real mouse.
  const at = (q) => ev(`(() => { const r = document.querySelector('${q}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const mouse = async (type, p) => { await send('Input.dispatchMouseEvent', { type, ...p, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }) }); };
  const press = async (p) => { await mouse('mouseMoved', p); await mouse('mousePressed', p); await mouse('mouseReleased', p); await sleep(200); };
  const POP = '.kc-sel-pop[data-for="versions-max"]';
  await press(await at('.dark-select[data-for="versions-max"] .kc-sel-btn')); const it20 = await at(POP + ' [data-v="20"]'); await mouse('mouseMoved', it20); await sleep(250);
  const hov = await ev(`(() => { const e = document.querySelector('${POP} [data-v="20"]'), d = document.createElement('i'); d.style.background = 'var(--bg-4)'; document.body.append(d); const w = getComputedStyle(d).backgroundColor; d.remove(); return [e.matches(':hover'), getComputedStyle(e).backgroundColor, w]; })()`);
  if (process.env.SHOT3) fs.writeFileSync(process.env.SHOT3, Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'));
  const col = await ev(`(() => { const R = (e) => { const r = document.createRange(); r.selectNodeContents(e); return Math.round(r.getBoundingClientRect().right * 10) / 10; }, s = document.querySelector('.dark-select[data-for="versions-max"] .kc-sel-txt'), it = [...document.querySelectorAll('${POP} .kc-sel-item')]; return { shown: R(s), list: it.map(R), size: [s, ...it].map((e) => getComputedStyle(e).fontSize) }; })()`);
  check('the numbers of the list are in one column with the one shown, same size', col.list.length === 5 && col.list.every((x) => Math.abs(x - col.shown) <= 0.6) && new Set(col.size).size === 1, col);
  await press(it20);
  check("the list is Amelie's, its hover too, and a click saves", hov[0] && hov[1] === hov[2] && await until(() => cfg().versionsMax === 20) && await ev(`document.querySelector('.dark-select[data-for="versions-max"] .kc-sel-txt').textContent`) === '20', [hov, cfg()]);
  if (process.env.SHOT2) fs.writeFileSync(process.env.SHOT2, Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'));
  await ev(`closeSettings()`); await sleep(200);
  await ev(`window.inkwell.versions.enable(false)`); const before = files().length;
  await ev(`window.inkwell.writeNote('nuova.md', 'uno')`); await ev(`window.inkwell.writeNote('nuova.md', 'due')`);
  check('switched off: nothing is kept, the note is saved', files().length === before && get('nuova.md').includes('due'));
  await ev(`window.inkwell.versions.enable(true)`);
  fs.chmodSync(VD, 0o500); await ev(`window.inkwell.writeNote('nuova.md', 'tre')`); fs.chmodSync(VD, 0o700);
  check('versions that cannot be written do not stop a save', get('nuova.md').includes('tre'));
  await sleep(200); await toggle(); await answer(true); await until(() => files().length === 0);
  check('off and "yes": switched off, and the box says so', cfg().versions === false && await until(() => ev(`document.querySelector('.dark-select[data-for="versions-max"]').style.display === 'none' && document.getElementById('versions-label').textContent === 'Enable versioning'`)));
  await toggle(); check('on again, without questions', await until(() => cfg().versions === true) && await ev(`document.getElementById('confirm-modal').style.display`) === 'none');
  check('off and "yes": no versions left, notes untouched', files().length === 0 && get('lavoro/diario.md').includes('Una nota.'));
  check('no errors in the page', errors.length === 0, errors);
} catch (e) { check('run', false, e.stack); } finally { stop(); await sleep(300); fs.rmSync(HOME, { recursive: true, force: true }); }
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
