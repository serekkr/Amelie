// The Backup tab: every destination can be reached and set up, switching one on is
// what turns it on (looking at it is not), an untested destination is never shown as
// a working one, and arriving at the tab never carries a stale answer around.
//
// History. On 2026-09-20 the tab listed four collapsible destinations (Local, Samba,
// VPN, WebDAV), each with its own switch, and a separate Sync tab listed its three
// methods the same way. Both were replaced (Oct–Dec 2026) by ONE card:
//   - a "Destination type" selector (Local / Samba / WebDAV; the VPN is the optional
//     tunnel card INSIDE Samba) that shows the chosen destination's fields;
//   - Sync and Backup cards side by side underneath, each with ONE on/off switch that
//     acts on the selected destination; Local is backup-only, so Sync hides there;
//   - no "test first" lock any more (serekkr 08/12/2026, "second decision"): the
//     switches stay free and an untested destination shows a GREY dot on its button,
//     a tested one a coloured dot.
// So the checks for collapsible bodies, chevrons and the separate Sync tab are gone —
// those structures no longer exist — and the same intents are checked on today's UI.
//
//   run: npm run test:bkdest    (needs a display; uses xvfb-run when present)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-bkdest'; const VAULT = `${HOME}/vault`; const PORT = 9381;
const SET = `${HOME}/.local/share/amelie/settings.json`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch {
  xvfb = false;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    console.log('SKIP: no xvfb-run and no display (dnf install xorg-x11-server-Xvfb)');
    process.exit(0);
  }
}
let child = null; process.on('exit', () => { try { if (child) process.kill(-child.pid, 'SIGKILL'); } catch (_) {} });
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 90000);
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
fs.mkdirSync(`${HOME}/dest`, { recursive: true });
fs.writeFileSync(`${VAULT}/notes/uno.md`, '---\ncreated: 2026-08-27 10:00\n---\n\nuno\n');
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(SET, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));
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
await sleep(2500);
await ev('openSettings()'); await sleep(900);
await ev(`document.querySelector('.tab-btn[data-tab="sync"]').click()`); await sleep(900);

const ok = [];
const say = (n, p, d = '') => { ok.push(p); console.log(`${p ? 'ok  ' : 'FAIL'}  ${n}${p ? '' : '  — ' + d}`); };
// Really on screen: its own display AND every ancestor's (a child of a hidden panel
// keeps its own display, which is how the old Sync-tab checks passed on a panel that
// no button can show any more).
const vis = id => ev(`(() => { const e = document.getElementById('${id}'); if (!e) return 'missing';
  // visibility counts too: the destination blocks share one grid cell and the ones not
  // picked are visibility:hidden (10/12/2026), still in the layout but not on screen.
  return e.getClientRects().length > 0 && e.checkVisibility({ visibilityProperty: true }) ? 'shown' : 'hidden'; })()`);
const kindBtn = k => `document.querySelector('#remote-kind-seg .vpn-type-btn[data-remote="${k}"]')`;
const pick = async k => { await ev(`${kindBtn(k)}.click()`); await sleep(500); };
const dot = k => ev(`(() => { const b = ${kindBtn(k)}; return b ? { bk: b.classList.contains('dest-bk'), active: b.classList.contains('dest-active') } : null; })()`);
const backupOn = () => ev(`document.getElementById('cfg-backup-remote-on').checked`);
const toggleBackup = async () => { await ev(`document.getElementById('cfg-backup-remote-on').click()`); await sleep(700); };
const BLOCK = { local: 'remote-local-block', samba: 'remote-samba-block', webdav: 'remote-webdav-block' };
const KINDS = Object.keys(BLOCK);

// ── Every destination can be reached ────────────────────────────────────────
for (const k of KINDS) say(`the ${k} destination is offered`, await ev(`!!${kindBtn(k)} && ${kindBtn(k)}.getClientRects().length > 0`) === true);
const LABEL = `document.querySelector('#bksec-remote label[data-i18n="sync.remote_kind"]')`;
say('the selector has a heading saying what it picks',
  await ev(`(${LABEL}?.textContent || '').trim().length > 0`) === true, await ev(`${LABEL}?.textContent`));
say('and it is translated, not the raw i18n key',
  !/sync\.remote_kind/.test(await ev(`${LABEL}?.textContent`) || 'sync.remote_kind'), await ev(`${LABEL}?.textContent`));
say('it sits ABOVE the destination buttons',
  await ev(`!!(${LABEL}?.compareDocumentPosition(document.getElementById('remote-kind-seg')) & Node.DOCUMENT_POSITION_FOLLOWING)`) === true);
say('the old pills are gone', await ev(`!document.getElementById('bk-transport-pills')`) === true);
say('and so is the recap that existed because of them',
  await ev(`!document.getElementById('bk-dest-summary')`) === true);

// A fresh profile has nothing switched on — no green switch where nothing is configured.
say('fresh profile: backup is off', await backupOn() === false);
say('fresh profile: sync is off', await ev(`document.getElementById('cfg-sync-on').checked`) === false);
for (const k of KINDS) { const d = await dot(k); say(`fresh profile: ${k} carries no "active" dot`, d && !d.active && !d.bk, JSON.stringify(d)); }

// Picking a destination shows ITS fields and only those, and does not switch it on —
// a destination can be set up before it is enabled.
for (const k of KINDS) {
  await pick(k);
  const shown = []; for (const j of KINDS) shown.push(j + '=' + await vis(BLOCK[j]));
  say(`picking ${k} shows only the ${k} fields`, KINDS.every((j, i) => shown[i] === j + '=' + (j === k ? 'shown' : 'hidden')), shown.join(' '));
  say(`and picking ${k} did NOT switch backup on`, await backupOn() === false);
}
// The VPN is no longer a destination of its own: it is the optional tunnel for Samba.
await pick('samba');
say('Samba offers the VPN card', await vis('remote-vpn-wizard') === 'shown', await vis('remote-vpn-wizard'));
await pick('webdav');
say('and only Samba does', await vis('remote-vpn-wizard') === 'hidden', await vis('remote-vpn-wizard'));

// Sync lives in the same tab, next to Backup, and Local has none (backup-only).
say('the Sync card sits in the Backup tab', await vis('bksec-sync') === 'shown' &&
  await ev(`!!document.getElementById('bksec-sync').closest('#tab-sync')`) === true, await vis('bksec-sync'));
await pick('local');
say('Local is backup-only: no Sync card', await vis('bksec-sync') === 'hidden', await vis('bksec-sync'));
say('but the Backup card is there', await vis('bksec-backup') === 'shown', await vis('bksec-backup'));

// ── An untested Local path is never shown as a working backup ───────────────
// It used to be refused outright; since 08/12/2026 the switch stays free and the
// destination's dot stays GREY until the path has passed a test.
await ev(`localStorage.removeItem('amelie-dest-verified'); localStorage.setItem('amelie-dest-verified-mig1', '1'); true`);
await ev(`(() => { const el = document.getElementById('cfg-local-path'); el.value = ${JSON.stringify(HOME + '/dest')};
          el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
await ev(`document.getElementById('btn-save-local').click()`); await sleep(800);
await toggleBackup();
say('the Local switch is free to turn on', await backupOn() === true);
let D = await dot('local');
say('but untested, Local shows a GREY dot, not a green one', D && D.active && !D.bk, JSON.stringify(D));
await toggleBackup();
say('switching it off again', await backupOn() === false);

await ev(`document.getElementById('btn-test-local').click()`); await sleep(1200);
say('the path test passes', /✓/.test(await ev(`document.getElementById('local-test-result').textContent`) || ''),
  await ev(`document.getElementById('local-test-result').textContent`));
await toggleBackup();
say('after the test the switch is on', await backupOn() === true);
D = await dot('local');
say('and Local\'s dot is green (tested + on)', D && D.active && D.bk, JSON.stringify(D));
say('and it is on in the saved config', await ev(`window.inkwell.readConfig().then(c => !!c.sync?.local?.enabled)`) === true);
await toggleBackup();
D = await dot('local');
say('switching it OFF clears the dot', D && !D.active && !D.bk, JSON.stringify(D));
say('and saves it off', await ev(`window.inkwell.readConfig().then(c => !c.sync?.local?.enabled)`) === true);

// ── Arriving at the tab: same state, no stale answer ────────────────────────
// Navigating is never switching off, and a test result is the answer to a button
// press — it must not greet you again on the next visit.
await toggleBackup();
await ev(`document.getElementById('btn-test-local').click()`); await sleep(1200);
say('Local is on, with a fresh test result on screen', await backupOn() === true &&
  /✓/.test(await ev(`document.getElementById('local-test-result').textContent`) || ''));

await ev('closeSettings && closeSettings()'); await sleep(500);
await ev('openSettings()'); await sleep(900);
await ev(`document.querySelector('.tab-btn[data-tab="sync"]').click()`); await sleep(700);
say('reopening Settings lands on the destination you left (Local)', await ev(`document.getElementById('cfg-remote-kind').value`) === 'local',
  await ev(`document.getElementById('cfg-remote-kind').value`));
say('reopening Settings keeps Local ON', await backupOn() === true);
D = await dot('local');
say('and still green', D && D.bk, JSON.stringify(D));
say('the old test result is gone', (await ev(`document.getElementById('local-test-result').textContent`) || '') === '',
  await ev(`document.getElementById('local-test-result').textContent`));

await ev(`document.getElementById('btn-test-local').click()`); await sleep(1200);
await ev(`document.querySelector('.tab-btn[data-tab="general"]').click()`); await sleep(500);
await ev(`document.querySelector('.tab-btn[data-tab="sync"]').click()`); await sleep(700);
say('switching away and back clears the test result too', (await ev(`document.getElementById('local-test-result').textContent`) || '') === '',
  await ev(`document.getElementById('local-test-result').textContent`));
say('and Local is still enabled — leaving the tab is not switching off', await backupOn() === true);

// ── Sync runs over ONE transport ────────────────────────────────────────────
// What the old Sync tab's "one method at a time" protected: with WebDAV active, the
// Samba sync switch must refuse to stay on (Local is exempt, it is not a remote).
await ev('closeSettings && closeSettings()'); await sleep(500);
await ev(`window.inkwell.readConfig().then(c => { c.sync.webdav = Object.assign({}, c.sync.webdav, { enabled: true }); return window.inkwell.writeConfig(c); })`);
await ev('openSettings()'); await sleep(900);
await ev(`document.querySelector('.tab-btn[data-tab="sync"]').click()`); await sleep(700);
await pick('samba');
await ev(`document.getElementById('cfg-sync-on').click()`); await sleep(700);
say('with WebDAV active, Samba sync cannot be switched on', await ev(`document.getElementById('cfg-sync-on').checked`) === false);
say('nor Samba backup', await (async () => { await toggleBackup(); return await backupOn() === false; })());
await pick('local');
if (await backupOn()) await toggleBackup();          // off, then switch it on by hand
await toggleBackup();
say('Local backup can still be switched on alongside it', await backupOn() === true &&
  await ev(`window.inkwell.readConfig().then(c => !!c.sync?.local?.enabled && !!c.sync?.webdav?.enabled)`) === true);

const shot = await send('Page.captureScreenshot', { format: 'png' });
// Into the throwaway HOME, never the repo: a test must not leave a file behind in
// the working tree for someone to commit by accident.
if (shot?.data) { const out = `${HOME}/bkdest-shot.png`; fs.writeFileSync(out, Buffer.from(shot.data, 'base64')); console.log('screenshot: ' + out); }
console.log(`\n${ok.every(Boolean) ? `all ${ok.length} passed` : `${ok.filter(Boolean).length}/${ok.length}`}`);
process.exit(ok.every(Boolean) ? 0 : 1);
