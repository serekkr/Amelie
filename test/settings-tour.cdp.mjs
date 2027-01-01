// Settings, every page in every language: no Italian left in the others, nothing cut or sticking out,
// and Samba | NFS moves nothing. run: node test/settings-tour.cdp.mjs
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { spawn } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), PORT = +(process.env.PORT || 9700), H = `/tmp/amelie-settour-${PORT}`, V = `${H}/vault/notes`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.rmSync(H, { recursive: true, force: true }); for (const d of ['Work/Northwind', 'Homelab']) fs.mkdirSync(`${V}/${d}`, { recursive: true }); fs.mkdirSync(`${H}/.local/share/amelie`, { recursive: true });
const names = []; for (let i = 0; i < 23; i++) names.push(`${i % 2 ? 'Homelab' : 'Work/Northwind'}/${['Production servers', 'Backup plan', 'Firewall rules', 'Meeting notes', 'Invoices'][i % 5]} ${String(i).padStart(2, '0')}`);
names.push('Homelab/Doppione', 'Work/Northwind/Doppione'); for (const n of names) fs.writeFileSync(`${V}/${n}.md`, `# ${n}\n\ntesto\n`);
fs.writeFileSync(`${V}/Homelab/hello.py`, 'print(1)\n');
fs.writeFileSync(`${H}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: `${H}/vault`, encryption: { enabled: false } })); fs.writeFileSync(`${H}/.local/share/amelie/settings.json`, JSON.stringify({ language: 'en', autoSaveSeconds: 600, sync: { enabled: false } }));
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
  const at = (sel) => js(`(() => { const e = ${sel}; if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  const click = async (sel) => { const p = await at(sel); if (!p) return false; for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', clickCount: 1 }); await sleep(250); return true; };
  const key = async (k) => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38 }[k] }); await sleep(120); };
  const q = (s) => `document.querySelector(${JSON.stringify(s)})`, shown = (i) => ev(`getComputedStyle(document.getElementById('${i}')).display !== 'none'`), shot = async (f) => process.env.SHOTS && fs.writeFileSync(`${process.env.SHOTS}/${f}.png`, Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));

  const A = async (x) => ev(`(async () => { ${x} })()`);
  await A(`document.getElementById('amelie-firstrun')?.remove(); document.getElementById('btn-settings').click();`); await sleep(800);
  for (const l of ['it', 'en', 'de', 'es', 'fr', 'pl', 'ro']) { const r = await A(`i18n.applyLanguage('${l}'); const out = { ita: [], cut: [], right: [] }, B = document.querySelector('#settings-modal .modal-body').getBoundingClientRect();
      for (const id of ['security', 'general', 'ui', 'sync', 'theme', 'shortcuts', 'about']) { document.querySelector('.tab-btn[data-tab="' + id + '"]').click(); await new Promise((r) => setTimeout(r, 120));
        for (const e of document.querySelectorAll('#settings-modal .tab-panel.active *')) { if (!e.offsetParent || getComputedStyle(e).visibility === 'hidden' || e.closest('.mrt, [class*=matrix]')) continue; const t = e.children.length ? '' : e.textContent.trim(), r = e.getBoundingClientRect(); if (r.width && r.right > B.right + 1) out.right.push(id + ': ' + (e.id || t));
          if (t && '${l}' !== 'it' && /(^|[ (])(della|degli|delle|dell'|cartella|nascost[ao]|mostra|radice|corrente|Barra|Nuov[ie])( |$|\\))/.test(t) && !/lang-dd/.test(e.id)) out.ita.push(id + ': ' + t); if (t && e.matches('button, label, span') && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') out.cut.push(id + ': ' + t); } } return out;`);
    check(`${l}: no Italian left`, r && !r.ita.length, r?.ita); check(`${l}: nothing cut, nothing sticks out`, r && !r.cut.length && !r.right.length, [r?.cut, r?.right]); }
  await A(`i18n.applyLanguage('en'); document.querySelector('.tab-btn[data-tab="ui"]').click();`); await sleep(250);
  const gaps = await js(`(() => { const r = [...document.querySelectorAll('#tab-ui .appearance-sliders > .field-group')].map((e) => e.getBoundingClientRect()); return [r[2].top - r[0].bottom, r[4].top - r[2].bottom, r[1].left - r[0].right].map(Math.round); })()`); check('User Interface: the same gap between all the boxes', new Set(gaps).size === 1, gaps);
  await A(`document.querySelector('.tab-btn[data-tab="sync"]').click(); document.querySelector('.vpn-type-btn[data-remote="samba"]')?.click();`); await sleep(300);
  const box = () => js(`['.seg-toggle', '#btn-save-remote', '#btn-sb-test-bottom', '#btn-clear-remote', '#bksec-sync', '#bksec-backup'].map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(); })`), kind = () => ev(`document.getElementById('cfg-share-type').value`);
  const s0 = await box(); await click(q('.seg-toggle [data-v="nfs"]')); const s1 = await box(), k1 = await kind(); check('a click chooses NFS and nothing moves', k1 === 'nfs' && s0.join('|') === s1.join('|') && !/0,0$/.test(s0[0]), [k1, s0, s1]);
  await A(`document.querySelector('.seg-toggle [aria-checked=true]').focus();`); await key('ArrowUp'); check('the arrows choose too', await kind() === '' && await ev(`document.activeElement.textContent`) === 'Samba', await kind());
  check('no errors in the page', !errs.length, errs);
} catch (e) { bad++; console.log('BROKEN', e.stack); } finally { stop(); fs.rmSync(H, { recursive: true, force: true }); }
console.log(`\n${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
