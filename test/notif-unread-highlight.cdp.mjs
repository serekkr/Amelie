// The bell said "2" and nothing said which two (serekkr 10/12/2026). New notifications
// are highlighted in the list; a click marks one read (highlight and count go), the ×
// removes it.
//
//   run: node test/notif-unread-highlight.cdp.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-notifhl'; const VAULT = `${HOME}/vault`; const PORT = 9417;

const sleep = ms => new Promise(r => setTimeout(r, ms));
let xvfb = true;
try { execSync('command -v xvfb-run', { stdio: 'ignore' }); }
catch { xvfb = false; if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { console.log('SKIP: no display'); process.exit(0); } }
let child = null; process.on('exit', () => { try { if (child) process.kill(-child.pid, 'SIGKILL'); } catch (_) {} });
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 90000);
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(`${HOME}/.local/share/amelie`, { recursive: true });
fs.mkdirSync(`${VAULT}/notes`, { recursive: true });
fs.mkdirSync(`${VAULT}/todo/today`, { recursive: true }); fs.mkdirSync(`${VAULT}/todo/upcoming`, { recursive: true });
const z = n => String(n).padStart(2, '0'), loc = d => `${d.getFullYear()}-${z(d.getMonth()+1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`;
const now = new Date(), past = new Date(now - 2*3600e3), dueSoon = new Date(+now + 20*3600e3), dueFar = new Date(+now + 3*86400e3);
// rang 2h ago, due in 20h (the user's case, 09/12/2026)
for (const n of ['n1','n2','n3','n4']) fs.writeFileSync(`${VAULT}/notes/${n}.md`, `---\ncreated: 2026-08-27 10:00\n---\n\n${n}\n`);
fs.writeFileSync(`${HOME}/.local/share/amelie/amelie.json`, JSON.stringify({ vaultPath: VAULT, encryption: { enabled: false } }));
fs.writeFileSync(`${HOME}/.local/share/amelie/settings.json`, JSON.stringify({ autoSaveSeconds: 30, sync: { enabled: false } }));
const ELECTRON = `${REPO}/node_modules/electron/dist/electron`;
const eargs = ['.', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--password-store=basic'];
child = xvfb
  ? spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x900x24', ELECTRON, ...eargs, '--ozone-platform=x11', '--disable-gpu'],
      { cwd: REPO, env: { ...process.env, HOME, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '', ELECTRON_RUN_AS_NODE: undefined, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  : spawn(ELECTRON, eargs, { cwd: REPO, env: { ...process.env, HOME, ELECTRON_RUN_AS_NODE: undefined, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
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
await ev(`(() => { addEventNotif('old one', true, '', 'notif.x_old', null, false, true);
  addEventNotif('new A', false, '', 'notif.x_a'); addEventNotif('new B', false, '', 'notif.x_b'); })()`);
await sleep(300);
say('the bell counts the two new ones', (await ev(`document.getElementById('notif-badge').textContent`)) === '2', await ev(`document.getElementById('notif-badge').textContent`));
await ev(`switchSidebarView('notifications')`); await sleep(400);
const hl = await ev(`[...document.querySelectorAll('#notifications-list .notif-row.unread .simple-name')].map(e => e.textContent.trim())`);
say('opening the list highlights exactly those two', JSON.stringify(hl) === JSON.stringify(['✗ new B', '✗ new A']), JSON.stringify(hl));
const order = await ev(`[...document.querySelectorAll('#notifications-list .notif-row')].map(r => r.classList.contains('unread'))`);
say('the highlighted ones come first, above the ones already seen', JSON.stringify(order) === JSON.stringify([true, true, false]), JSON.stringify(order));
say('and opening it does not clear the count', (await ev(`document.getElementById('notif-badge').textContent`)) === '2');
const bg = await ev(`getComputedStyle(document.querySelector('#notifications-list .notif-row.unread')).backgroundColor`);
say('the highlight is visible (not transparent)', bg && !/rgba\(0, 0, 0, 0\)|transparent/.test(bg), bg);
await ev(`document.querySelector('#notifications-list .notif-row.unread .simple-main').click()`); await sleep(300);
const rows = () => ev(`[...document.querySelectorAll('#notifications-list .notif-row')].map(r => (r.classList.contains('unread') ? '*' : '') + r.querySelector('.simple-name').textContent.trim())`);
let after = await rows();
say('a click does NOT delete the notification', after.length === 3 && after.some(x => x.endsWith('new B')), JSON.stringify(after));
say('and it stays where it was (positions do not change on click)', JSON.stringify(after.map(x => x.replace('*', ''))) === JSON.stringify(['✗ new B', '✗ new A', '✓ old one']), JSON.stringify(after));
say('it only takes its highlight off', after.includes('✗ new B') && after.includes('*✗ new A'), JSON.stringify(after));
say('and the bell goes to 1', (await ev(`document.getElementById('notif-badge').textContent`)) === '1');
await ev(`document.querySelector('#notifications-list .notif-row.unread .simple-main').click()`); await sleep(300);
say('the second click empties the bell', (await ev(`getComputedStyle(document.getElementById('notif-badge')).display`)) === 'none');
say('all three still listed, none highlighted', (await rows()).length === 3 && (await ev(`document.querySelectorAll('#notifications-list .notif-row.unread').length`)) === 0);
await ev(`document.querySelector('#notifications-list .notif-row .simple-remove').click()`); await sleep(300);
say('only the × removes one', (await rows()).length === 2, JSON.stringify(await rows()));
// A sync that went fine is a log line, not a notification (10/12/2026).
await ev(`logSyncEventNotif({ op: 'twoway', status: 'ok', manual: true, dests: ['webdav'] })`); await sleep(300);
say('a successful sync adds no bell count', (await ev(`getComputedStyle(document.getElementById('notif-badge')).display`)) === 'none');
say('but it is in the log, not highlighted', (await ev(`[...document.querySelectorAll('#notifications-list .notif-row')].some(r => !r.classList.contains('unread') && /sync/i.test(r.textContent))`)) === true);
await ev(`logSyncEventNotif({ op: 'twoway', status: 'error', manual: true, error: 'boom' })`); await sleep(300);
say('a failed sync still rings', (await ev(`document.getElementById('notif-badge').textContent`)) === '1');
// Automatic sync and automatic backup that went fine: log only, the bell stays as it is
// (11/12/2026). Nor does a manual one: the bell is for errors only.
const badge = () => ev(`(() => { const b = document.getElementById('notif-badge'); return getComputedStyle(b).display === 'none' ? '0' : b.textContent; })()`);
// A later good sync settles the sync errors, held deletes included; nothing else (27/12/2026).
await ev(`logSyncEventNotif({ op: 'twoway', status: 'error', manual: true, error: 'x', heldDeletes: { where: 'remote', count: 816, total: 900, target: 'host/dir' } })`);
await ev(`logSyncEventNotif({ op: 'backup', status: 'error', manual: true, error: 'disk full' })`); await sleep(300);
say('failed sync, held deletes, failed backup: three', (await badge()) === '3', await badge());
await ev(`logSyncEventNotif({ op: 'twoway', status: 'ok', manual: false, unchanged: true, empty: true })`); await sleep(200);
say('an empty vault settles nothing', (await badge()) === '3', await badge());
await ev(`logSyncEventNotif({ op: 'backup', status: 'ok', manual: true, dests: ['local'] })`); await sleep(200);
say('a good backup does not settle sync errors', (await badge()) === '3', await badge());
await ev(`logSyncEventNotif({ op: 'twoway', status: 'ok', manual: false, unchanged: true })`); await sleep(300);
say('a good sync leaves only the backup error', (await badge()) === '1', await badge());
const settled = await rows();
say('the settled errors stay listed, below the good sync', settled[0].startsWith('*✗') && settled.findIndex(x => /816/.test(x)) > settled.findIndex(x => x.startsWith('✓')) && settled.some(x => /^✗ Sync failed/.test(x)), JSON.stringify(settled));
say('and stay read after a restart', (await ev(`JSON.parse(localStorage.getItem('amelie-event-notifs')).filter(e => e.unread).length`)) === 1);
await ev(`logSyncEventNotif({ op: 'twoway', status: 'error', manual: false, error: 'again' })`); await sleep(200);
say('a NEW automatic failure after that rings again, on its own line', (await badge()) === '2' && (await rows()).filter(x => /✗ Sync failed/.test(x)).length === 2, JSON.stringify(await rows()));
await ev(`logSyncEventNotif({ op: 'twoway', status: 'error', manual: false, error: 'still' })`); await sleep(200);
say('and one that keeps failing stays one line', (await badge()) === '2' && (await rows()).filter(x => /✗ Sync failed/.test(x)).length === 2, JSON.stringify(await rows()));
await ev(`(() => { _eventNotifs = _eventNotifs.filter(e => !e.unread); _saveEventNotifs(); updateNotifBell(); renderNotificationsView(); })()`); await sleep(200);
const b0 = await badge();
await ev(`logSyncEventNotif({ op: 'twoway', status: 'ok', manual: false, dests: ['webdav'] })`); await sleep(300);
await ev(`logSyncEventNotif({ op: 'backup', status: 'ok', manual: false, dests: ['local'] })`); await sleep(300);
await ev(`logSyncEventNotif({ op: 'backup', status: 'ok', manual: false, dests: ['local'] })`); await sleep(300);
say('automatic sync + automatic backup OK: the bell does not change', (await badge()) === b0, { b0, now: await badge() });
say('but both are in the log, not highlighted',
  (await ev(`(() => { const r = [...document.querySelectorAll('#notifications-list .notif-row')];
    const bk = r.filter(x => /backup/i.test(x.textContent)), sy = r.filter(x => /sync/i.test(x.textContent) && !x.classList.contains('unread'));
    return bk.length >= 1 && bk.every(x => !x.classList.contains('unread')) && sy.length >= 1
      && document.querySelectorAll('#notifications-list .notif-row.unread').length === Number(${JSON.stringify(b0)}); })()`)) === true);
await ev(`logSyncEventNotif({ op: 'backup', status: 'ok', manual: true, dests: ['local'] })`); await sleep(300);
say('a manual backup OK does not ring either (routine)', (await badge()) === b0, { b0, now: await badge() });
await ev(`logSyncEventNotif({ op: 'backup', status: 'error', manual: false, error: 'disk' })`); await sleep(300);
say('an automatic backup that FAILED rings', Number(await badge()) === Number(b0) + 1, { b0, now: await badge() });
await ev(`logSyncEventNotif({ op: 'twoway', status: 'error', manual: false, error: 'net' })`); await sleep(300);
// (it joins the sync-failure line already in the list, still highlighted — one line per kind)
say('an automatic sync that FAILED is highlighted', (await ev(`[...document.querySelectorAll('#notifications-list .notif-row.unread')].some(r => /sync/i.test(r.textContent) && /✗/.test(r.textContent))`)) === true && Number(await badge()) >= Number(b0) + 1, { b0, now: await badge() });
const pass = ok.filter(Boolean).length;
console.log(`\n${pass}/${ok.length} ${pass === ok.length ? 'passed' : ''}`);
process.exit(pass === ok.length ? 0 : 1);
