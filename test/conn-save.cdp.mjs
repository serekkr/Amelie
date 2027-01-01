// Backup destination connection fields are saved ONLY by the Save button (serekkr 08/12/2026):
// a typo in the password box must not be written by any other autosave.
// folder into the chosen folder, keeps the original, never overwrites ("name (1)").
// Runs on a throwaway vault under /tmp, never the real one.
//
//   run: node test/copy-to.cdp.mjs     (needs a display; uses xvfb-run when present)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-connsave'; const VAULT = `${HOME}/vault`; const PORT = 9397;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch { xvfb = false; if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no display'); process.exit(0); } }
let child = null; process.on('exit', () => { try { if (child) process.kill(-child.pid, 'SIGKILL'); } catch (_) {} });
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 90000);
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
fs.writeFileSync(`${VAULT}/notes/uno.md`, '---\ncreated: 2026-08-27 10:00\n---\n\nuno\n');
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false, backupTransport: 'webdav', webdav: { enabled: false, url: 'https://dav.example/remote.php/dav/', username: 'orig', password: 'origpass', remotePath: 'amelie/backup' } } }));
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const eargs = ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic'];
child = xvfb
  ? spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', ELECTRON, ...eargs, '--ozone-platform=x11', '--disable-gpu'],
      { cwd: REPO, env: { ...process.env, HOME, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', ELECTRON_RUN_AS_NODE: undefined }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  : spawn(ELECTRON, eargs, { cwd: REPO, env: { ...process.env, HOME, ELECTRON_RUN_AS_NODE: undefined }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
let target = null;
for (let i = 0; i < 40 && !target; i++) { await sleep(500); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page' && /index\.html/.test(t.url)); } catch (_) {} }
if (!target) { console.error('no app'); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (m, p) => new Promise(res => { const my = ++id; pending.set(my, r => res(r.result)); ws.send(JSON.stringify({ id: my, method: m, params: p })); setTimeout(() => { if (pending.delete(my)) res(null); }, 15000); });
const ev = x => send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }).then(r => r?.result?.value);
await sleep(3000);
const ok = []; const say = (n, p, d = '') => { ok.push(p); console.log(`${p ? 'ok  ' : 'FAIL'}  ${n}${p ? '' : '  — ' + d}`); };

const disk = () => ev(`window.inkwell.readConfig().then(c => ({ url: c.sync?.webdav?.url, user: c.sync?.webdav?.username, pass: c.sync?.webdav?.password, smb: c.sync?.samba || c.sync?.vpn?.smb || null }))`);
const type = (id, v) => ev(`(() => { const el = document.getElementById('${id}'); el.focus(); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); el.blur(); return true; })()`);
const idle = id => ev(`document.getElementById('${id}').classList.contains('conn-save-idle')`);
await ev(`openSettings()`); await sleep(400);
await ev(`document.querySelector('.tab-btn[data-tab="sync"]').click()`); await sleep(400);
await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="webdav"]').click()`); await sleep(600);
let d = await disk();
say('seeded WebDAV password is on disk', d.pass === 'origpass', JSON.stringify(d));
say('Save is idle while nothing changed', await idle('btn-save-remote') === true);
await type('cfg-webdav-pass', 'TYPO');
say('Save wakes up after typing', await idle('btn-save-remote') === false);
await sleep(1200);   // debounced autosave window
await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="samba"]').click()`); await sleep(500);
await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="webdav"]').click()`); await sleep(500);
await ev(`(() => { const t = document.getElementById('cfg-backup-remote-on'); t.click(); return true; })()`); await sleep(500);
d = await disk();
say('typo NOT saved by blur / destination switch / toggle', d.pass === 'origpass', JSON.stringify(d));
say('the typed value is still in the field', await ev(`document.getElementById('cfg-webdav-pass').value`) === 'TYPO');
await ev(`closeSettings()`); await sleep(600);
d = await disk();
say('typo NOT saved by closing Settings', d.pass === 'origpass', JSON.stringify(d));
await ev(`openSettings()`); await sleep(400);
say('reopening shows the saved password again', await ev(`document.getElementById('cfg-webdav-pass').value`) === 'origpass');
await ev(`document.querySelector('.tab-btn[data-tab="sync"]').click()`); await sleep(300);
await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="webdav"]').click()`); await sleep(400);
await type('cfg-webdav-user', 'newuser'); await type('cfg-webdav-pass', 'newpass');
await ev(`document.getElementById('btn-save-remote').click()`); await sleep(800);
d = await disk();
say('Save writes user + password', d.user === 'newuser' && d.pass === 'newpass', JSON.stringify(d));
say('Save goes idle again after saving', await idle('btn-save-remote') === true);
// Samba fields too
await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="samba"]').click()`); await sleep(500);
await type('cfg-smb-user', 'smbtypo'); await sleep(1000);
await ev(`closeSettings()`); await sleep(600);
const raw = await ev(`window.inkwell.readConfig().then(c => JSON.stringify(c))`);
say('Samba user typo NOT saved', !String(raw).includes('smbtypo'));
// Local path
await ev(`openSettings()`); await sleep(400);
await ev(`document.querySelector('.tab-btn[data-tab="sync"]').click()`); await sleep(300);
await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="local"]').click()`); await sleep(400);
await type('cfg-local-path', '/tmp/amelie-connsave/bk');
say('Local Save wakes up', await idle('btn-save-local') === false);
await ev(`document.getElementById('btn-save-local').click()`); await sleep(800);
const raw2 = await ev(`window.inkwell.readConfig().then(c => JSON.stringify(c))`);
say('Local Save writes the path', String(raw2).includes('/tmp/amelie-connsave/bk'));
// "Back up now" / "Sync now" are always shown, greyed while their job is off (08/12/2026)
const nowBtn = id => ev(`(() => { const b = document.getElementById('${id}'); const blk = b.closest('#manual-backup-block, #sync-now-block'); return { shown: !!b.offsetParent, disabled: b.disabled, title: blk.title }; })()`);
await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="webdav"]').click()`); await sleep(500);
let nb = await nowBtn('btn-test-twoway');
// Off = only the name and the switch (serekkr 01/01/2027); on = the whole card again.
const cards = () => ev(`['sync','backup'].map(k => { const c = document.getElementById('bksec-' + k); return [[...c.querySelectorAll('input:not([type=checkbox]), select, button, .kc-sel-btn')].filter(x => x.offsetParent).length, !!c.querySelector('.slider').offsetParent, Math.round(c.getBoundingClientRect().height)]; })`);
const flip = on => ev(`['cfg-sync-on','cfg-backup-remote-on'].forEach(i => document.getElementById(i).checked = ${on}); true`);
await flip(false); const off = await cards(); await flip(true); const on = await cards();
say('Sync and Backup off: only the switch is left, in a small card', off.every(c => c[0] === 0 && c[1] && c[2] < 70), JSON.stringify(off));
say('switched on: folder, frequency and button are back', on.every(c => c[0] >= 3 && c[2] > 150), JSON.stringify(on));
await ev(`document.getElementById('cfg-sync-on').checked = false; true`); const half = await cards();
say('one on and one off: the one that is off stays small', half[0][2] < 70 && half[1][2] > 150, JSON.stringify(half)); await flip(true);
say('Sync now stays grey until the switch is saved, with no hover text', nb.disabled === true && nb.title === '', JSON.stringify(nb));
// The "Manual backup" title is replaced by the last-backup line (08/12/2026)
const lb = await ev(`(() => { const r = document.getElementById('backup-last-line'); const n = r.querySelector('.lastbk-none'), h = r.querySelector('.lastbk-has');
  return { inBlock: !!r.closest('#manual-backup-block'), shown: !!r.offsetParent, none: n.offsetParent ? n.textContent : null, has: h.offsetParent ? h.textContent : null }; })()`);
say('last-backup line sits in the manual backup row', lb.inBlock && lb.shown, JSON.stringify(lb));
say('with no backup it says so', lb.none === 'No backups yet' && lb.has === null, JSON.stringify(lb));
await ev(`updateBackupDestLines({ lastBackupAt: Date.UTC(2026, 11, 8, 11, 0, 25), lastBackupAtLocal: Date.UTC(2026, 11, 8, 11, 0, 25) }, null)`);
// Back up now follows the VIEWED destination; the date stays when it is switched off
await ev(`state.config.sync = Object.assign(state.config.sync || {}, { local: { enabled: true, path: '/tmp/x' }, webdav: Object.assign(state.config.sync.webdav || {}, { enabled: false }) }); true`);
await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="webdav"]').click()`); await sleep(300);
await ev(`state.config.sync.local = { enabled: true, path: '/tmp/x' }; state.config.sync.webdav.enabled = false; updateActionNowButtons(); updateBackupDestLines({ lastBackupAt: 1, lastBackupAtRemote: Date.UTC(2026, 11, 8, 11, 0, 25) }, null); true`);
await flip(true);
say('WebDAV off (Local on): Back up now is grey on the WebDAV view', await ev(`document.getElementById('btn-backup-now-top').disabled`) === true);
say('and its last-backup date is still shown', await ev(`document.querySelector('#backup-last-line .lastbk-has').offsetParent !== null && /2026/.test(document.querySelector('#backup-last-line .lastbk-when').textContent)`) === true);
say('no hover text on the backup row', await ev(`document.getElementById('manual-backup-block').title`) === '');
// Sync card twin: "Never synced" / "Last sync: …"
await ev(`updateBackupDestLines({}, null)`);
say('Sync row says "Never synced" when it never ran', await ev(`(() => { const n = document.querySelector('#sync-last-line .lastsync-none'); return n.offsetParent ? n.textContent : null; })()`) === 'Never synced');
await ev(`updateBackupDestLines({ lastTwowayAt: Date.UTC(2026, 11, 8, 13, 5, 0), lastTwowayAtByKind: { [currentRemoteKind()]: Date.UTC(2026, 11, 8, 13, 5, 0) } }, null)`);
say('a sync of ANOTHER destination is not shown here', await ev(`(() => { updateBackupDestLines({ lastTwowayAtByKind: { [currentRemoteKind() === 'webdav' ? 'samba' : 'webdav']: 1 } }, null); return document.querySelector('#sync-last-line .lastsync-none').offsetParent !== null; })()`) === true);
await ev(`updateBackupDestLines({ lastTwowayAtByKind: { [currentRemoteKind()]: Date.UTC(2026, 11, 8, 13, 5, 0) } }, null)`);
say('and "Last sync: <date>" after a sync', await ev(`document.querySelector('#sync-last-line .lastsync-has').offsetParent !== null && /2026/.test(document.querySelector('#sync-last-line .lastsync-when').textContent)`) === true);
const lv = await ev(`[document.getElementById('sync-now-block'), document.getElementById('manual-backup-block')].map(e => Math.round(e.getBoundingClientRect().top))`);
say('Manual sync and backup rows sit at the same height', lv[0] === lv[1], JSON.stringify(lv));
// Switches are free; an untested destination shows GREY dots, a tested one coloured (08/12/2026)
await ev(`closeSettings()`); await sleep(400);
await ev(`localStorage.removeItem('amelie-dest-verified'); localStorage.setItem('amelie-dest-verified-mig1', '1'); true`);
await ev(`window.inkwell.readConfig().then(c => { c.sync.webdav.enabled = true; c.sync.local = { enabled: false, path: '' }; c.sync.twoway = { enabled: false }; return window.inkwell.writeConfig(c); })`);
await ev(`openSettings()`); await sleep(400);
await ev(`document.querySelector('.tab-btn[data-tab="sync"]').click()`); await sleep(300);
await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="webdav"]').click()`); await sleep(400);
const wd = () => ev(`(() => { const b = document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="webdav"]'); return { bk: b.classList.contains('dest-bk'), active: b.classList.contains('dest-active') }; })()`);
say('switches are not locked', await ev(`!document.getElementById('cfg-backup-remote-on').disabled && !document.getElementById('cfg-sync-on').disabled`) === true);
let W = await wd();
say('WebDAV backup ON but never tested: grey dot (not green)', W.active && !W.bk, JSON.stringify(W));
await ev(`markDestVerified('webdav'); true`);
W = await wd();
say('after a passed test the dot turns green', W.bk === true, JSON.stringify(W));
await type('cfg-webdav-pass', 'changed2'); await ev(`document.getElementById('btn-save-remote').click()`); await sleep(800);
W = await wd();
say('saving NEW untested values turns it grey again', !W.bk, JSON.stringify(W));
say('the password is not stored in clear', !(await ev(`localStorage.getItem('amelie-dest-verified') || ''`)).includes('changed2'));
// One-time adoption: a destination already ON before this update stays green
await ev(`closeSettings()`); await sleep(400);
await ev(`localStorage.removeItem('amelie-dest-verified'); localStorage.removeItem('amelie-dest-verified-mig1'); true`);
await ev(`openSettings()`); await sleep(400);
await ev(`document.querySelector('.tab-btn[data-tab="sync"]').click()`); await sleep(300);
await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="webdav"]').click()`); await sleep(400);
W = await wd();
say('a destination already running before the update is adopted (green)', W.bk === true, JSON.stringify(W));
say('a destination with nothing on shows no dot', await ev(`getComputedStyle(document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="samba"]'), '::after').display`) === 'none');
// Test connection must SHOW its answer (08/12/2026: it ran with the result line hidden)
await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="local"]').click()`); await sleep(200);
await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="webdav"]').click()`); await sleep(300);
await ev(`document.getElementById('btn-test-webdav').click()`); await sleep(2500);
say('WebDAV Test connection shows its result', await ev(`(() => { const r = document.getElementById('wd-test-summary'); return !!r.offsetParent && r.textContent.length > 0; })()`) === true);
// WebDAV test checklist (08/12/2026): a tiny fake WebDAV server answers PROPFIND/PUT/DELETE
{
  const http = await import('node:http');
  let puts = 0, dels = 0, refuseWrite = false;
  const srv = http.createServer((q, s) => {
    if (q.method === 'PROPFIND') { s.writeHead(207); return s.end('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>'); }
    if (q.method === 'PUT') { puts++; q.resume(); s.writeHead(refuseWrite ? 507 : 201); return s.end(); }
    if (q.method === 'DELETE') { dels++; s.writeHead(204); return s.end(); }
    s.writeHead(405); s.end();
  });
  await new Promise(r => srv.listen(9481, '127.0.0.1', r));
  await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="webdav"]').click()`); await sleep(300);
  await type('cfg-webdav-url', 'http://127.0.0.1:9481/remote.php/dav/'); await type('cfg-webdav-user', 'u'); await type('cfg-webdav-pass', 'p');
  await ev(`document.getElementById('btn-test-webdav').click()`); await sleep(1500);
  const C = await ev(`(() => { const g = id => { const r = document.getElementById(id); return { dot: r.querySelector('.tc-dot').className, res: r.querySelector('.tc-result').textContent }; };
    const cl = document.getElementById('wd-test-checklist'); const sm = document.getElementById('wd-test-summary');
    return { shown: !!cl.offsetParent, inCard: !!cl.closest('#bksec-remote'), reach: g('wd-tc-reach'), write: g('wd-tc-write'), sum: sm.textContent, sumShown: !!sm.offsetParent }; })()`);
  say('WebDAV test shows the checklist inside the destination card', C.shown && C.inCard, JSON.stringify(C));
  say('reachable ✓ with latency', /ok/.test(C.reach.dot) && /✓ \d+ms/.test(C.reach.res), JSON.stringify(C.reach));
  say('write: just ✓ (latency is on the reach row)', /ok/.test(C.write.dot) && C.write.res === '✓', JSON.stringify(C.write));
  say('and "Test passed"', C.sumShown && /Test passed/.test(C.sum), C.sum);
  say('the probe file is written and deleted', puts === 1 && dels === 1, `puts=${puts} dels=${dels}`);
  refuseWrite = true;
  await ev(`document.getElementById('btn-test-webdav').click()`); await sleep(1500);
  const F = await ev(`({ write: document.querySelector('#wd-tc-write .tc-dot').className, sum: document.getElementById('wd-test-summary').textContent })`);
  say('a server that refuses writes fails on the write row', /fail/.test(F.write) && /failed/i.test(F.sum), JSON.stringify(F));
  // The core says "Spazio esaurito" (Italian, in main.js): it must read in the UI language.
  const W = await ev(`document.querySelector('#wd-tc-write .tc-result').textContent + ' | ' + document.getElementById('wd-test-summary').textContent`);
  say('the core error is shown in English, not Italian', /No space left/.test(W) && !/Spazio|esaurito/.test(W), W);
  // Red "Test failed" box: same height as the checklist rows, like the green one.
  const HB = await ev(`(() => { const r = document.getElementById('wd-tc-write').getBoundingClientRect().height, b = document.getElementById('wd-test-summary').getBoundingClientRect().height; return [r, b].map(x => x.toFixed(1)).join('/'); })()`);
  say('the red result box is as tall as a checklist row', HB.split('/')[0] === HB.split('/')[1], HB);
  // translateMainError on its own: Italian core texts and system errors, in English and German.
  const TR = await ev(`(() => { const a = [translateMainError('Cartella non trovata'), translateMainError("EACCES: permission denied, open '/mnt/x'"), translateMainError('connect ETIMEDOUT 10.0.0.1:445'), translateMainError('Samba: host/share mancante')];
    const prev = window.i18n.getCurrentLang(); window.i18n.applyLanguage('de'); const d = translateMainError('Autenticazione fallita'); window.i18n.applyLanguage(prev); return JSON.stringify([...a, d]); })()`);
  const tr = JSON.parse(TR);
  say('core texts and system errors are translated', tr[0] === 'Folder not found' && tr[1] === "Permission denied: '/mnt/x'" && tr[2] === 'Timed out: 10.0.0.1:445' && tr[3] === 'Samba: host/share missing' && tr[4] === 'Anmeldung fehlgeschlagen', TR);
  srv.close();
}
// Test answers go away when you leave: another Settings tab, or another destination (serekkr 08/12/2026).
{
  const shown = `(() => { const v = id => { const e = document.getElementById(id); return !!e && e.style.display !== 'none' && getComputedStyle(e).display !== 'none'; };
    return { wd: v('wd-test-checklist'), sb: v('sb-test-checklist'), sbsum: v('sb-test-summary') }; })()`;
  const fake = `(() => { ['wd-test-checklist','sb-test-checklist'].forEach(id => document.getElementById(id).style.display = '');
    const s = document.getElementById('sb-test-summary'); s.style.display = 'block'; s.textContent = '✓ Test passed'; })()`;
  await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="samba"]').click()`); await sleep(400);
  await ev(fake);
  await ev(`document.querySelector('.tab-btn[data-tab="general"]').click()`); await sleep(300);
  await ev(`document.querySelector('.tab-btn[data-tab="sync"]').click()`); await sleep(400);
  let S = await ev(shown);
  say('another Settings tab and back: no test result left', !S.wd && !S.sb && !S.sbsum, JSON.stringify(S));
  await ev(fake);
  await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="webdav"]').click()`); await sleep(300);
  await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="samba"]').click()`); await sleep(400);
  S = await ev(shown);
  say('another destination and back: no test result left', !S.wd && !S.sb && !S.sbsum, JSON.stringify(S));
}
// Samba: Save/Test/Clear on the same line as "Import VPN configuration" when nothing is in
// between; back on their own row under the test results (serekkr 08/12/2026).
{
  await ev(`document.querySelector('.tab-btn[data-tab="general"]').click()`); await sleep(200);
  await ev(`document.querySelector('.tab-btn[data-tab="sync"]').click()`); await sleep(300);
  await ev(`document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="samba"]').click()`); await sleep(500);
  const geo = `(() => { const i = document.getElementById('wg-import-title'), b = document.querySelector('#clear-remote-row .eq-btns');
    const c = document.getElementById('sb-test-checklist'); const ir = i.getBoundingClientRect(), br = b.getBoundingClientRect(), cr = c.getBoundingClientRect();
    return { di: Math.round((br.top + br.height / 2) - (ir.top + ir.height / 2)), below: Math.round(br.top - cr.bottom), impVis: ir.height > 0 }; })()`;
  let G = await ev(geo);
  say('samba: buttons on the Import VPN line', G.impVis && Math.abs(G.di) <= 2, JSON.stringify(G));
  const n = await ev(`new Promise(r => { let k = 0; const mo = new MutationObserver(ms => k += ms.length); mo.observe(document.getElementById('clear-remote-row'), { attributes: true }); setTimeout(() => { mo.disconnect(); r(k); }, 600); })`);
  say('and it settles (no re-layout loop)', n === 0, 'mutations: ' + n);
  const hit = await ev(`(() => { const i = document.getElementById('wg-import-title'), r = i.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!e && i.contains(e); })()`);
  say('"Import VPN configuration" is still clickable (the row does not cover it)', hit === true);
  await ev(`document.getElementById('sb-test-checklist').style.display = ''`); await sleep(300);
  G = await ev(geo);
  say('with test results showing, the buttons go back under them', G.below >= 0, JSON.stringify(G));
  await ev(`document.getElementById('sb-test-checklist').style.display = 'none'`); await sleep(300);
  G = await ev(geo);
  say('and come back up when they go', Math.abs(G.di) <= 2, JSON.stringify(G));
}
// Samba and WebDAV cards line up: same field rows, same buttons row, same card height (serekkr 08/12/2026).
{
  const g = k => ev(`(async () => { document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="${k}"]').click(); await new Promise(r => setTimeout(r, 500));
    const u = '${k}' === 'samba' ? 'smb' : 'webdav'; const T = s => Math.round(document.querySelector(s).getBoundingClientRect().top);
    return [T('#cfg-' + u + '-user'), T('#clear-remote-row .eq-btns'), Math.round(document.getElementById('bksec-remote').getBoundingClientRect().bottom)].join(','); })()`);
  const a = await g('samba'), b = await g('webdav');
  say('samba and webdav cards are the same (user row, buttons, card bottom)', a === b, a + ' vs ' + b);
}
const bad = ok.filter(x => !x).length;
console.log(`\n${ok.length - bad}/${ok.length} ok`);
process.exit(bad ? 1 : 0);
