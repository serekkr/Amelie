// ToDo notifications (serekkr 09/12/2026): a reminder that has rung stays in Amelie's bell,
// and its row is a message only: clicking it does nothing (the × dismisses it).
// Runs on a throwaway vault under /tmp, with NO session bus: its test reminders ring, and with
// the real DBus they popped up on the user's KDE desktop (09/12/2026).
//
//   run: node test/todo-notif-click.cdp.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-notifclick'; const VAULT = `${HOME}/vault`; const PORT = 9397;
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
fs.writeFileSync(`${VAULT}/todo/today/dentista.md`, `---\ncreated: 2026-12-01 10:00\ndue: ${loc(dueSoon)}\nremind: ${loc(past)}\n---\ndentista`);
// rang 2h ago, due in 3 days: the reminder has rung, so it belongs in the bell too
fs.writeFileSync(`${VAULT}/todo/upcoming/lontano.md`, `---\ncreated: 2026-12-01 10:00\ndue: ${loc(dueFar)}\nremind: ${loc(past)}\n---\nlontano`);
fs.writeFileSync(`${VAULT}/todo/today/altro.md`, `---\ncreated: 2026-12-01 10:00\n---\naltro`);
fs.writeFileSync(`${VAULT}/notes/uno.md`, '---\ncreated: 2026-08-27 10:00\n---\n\nuno\n');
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



// ── ToDo notifications (serekkr 09/12/2026) ──────────────────────────────────
await ev(`refreshTodoAlerts()`); await sleep(500);
const titles = await ev(`_dueTodos().map(x => x.title)`);
say('a task whose reminder rang is in the bell (due in 20h)', Array.isArray(titles) && titles.includes('dentista'), JSON.stringify(titles));
say('a task whose reminder rang is in the bell (due in 3 days)', Array.isArray(titles) && titles.includes('lontano'), JSON.stringify(titles));
await ev(`switchSidebarView('notifications')`); await sleep(300);
const rows = await ev(`[...document.querySelectorAll('#notifications-list .notif-row .simple-name')].map(e => e.textContent)`);
say('the Notifications view lists them', Array.isArray(rows) && rows.includes('dentista') && rows.includes('lontano'), JSON.stringify(rows));
// Rows are not a link to the board (serekkr 09/12/2026: "solo messaggio"). Since 10/12/2026
// a click marks the notification read (highlight off, out of the bell count); only the ×
// removes it — never the ToDo view, and the task itself stays on the board.
const before = await ev(`$('todo-view').style.display`);
await ev(`(() => { const r = [...document.querySelectorAll('#notifications-list .notif-row')].find(r => r.querySelector('.simple-name')?.textContent === 'lontano'); r.querySelector('.simple-main').click(); })()`);
await sleep(800);
say('clicking a ToDo row in the Notifications view does not open the ToDo view', await ev(`$('todo-view').style.display`) === before && await ev(`_sidebarView`) === 'notifications');
say('it only marks it read: still listed, no longer highlighted', await ev(`(() => { const r = [...document.querySelectorAll('#notifications-list .notif-row')].find(r => r.querySelector('.simple-name')?.textContent === 'lontano'); return !!r && !r.classList.contains('unread') && _dueTodos().some(x => x.title === 'lontano'); })()`) === true);
await ev(`switchSidebarView('files')`); await sleep(300);
await ev(`toggleNotifPopup()`); await sleep(300);
await ev(`(() => { const r = [...document.querySelectorAll('#notif-popup-list .notif-row')].find(r => r.querySelector('.notif-row-title')?.textContent === 'dentista'); r.querySelector('.notif-row-info').click(); })()`);
await sleep(800);
say('clicking a ToDo row in the bell popup does nothing (popup stays, no ToDo view)', await ev(`$('notif-popup').style.display`) === 'block' && await ev(`$('todo-view').style.display`) === before);
say('and it does not look clickable either', await ev(`getComputedStyle(document.querySelector('#notif-popup-list .notif-row .notif-row-info')).cursor`) !== 'pointer');
say('the × still dismisses it', await ev(`(() => { const r = [...document.querySelectorAll('#notif-popup-list .notif-row')].find(r => r.querySelector('.notif-row-title')?.textContent === 'dentista'); r.querySelector('.notif-dismiss').click(); return !_dueTodos().some(x => x.title === 'dentista'); })()`) === true);

// Read rows are ONE list, newest first: a read deadline sits among the events by its date.
await ev(`switchSidebarView('files')`); await sleep(200);
await ev(`(() => { _eventNotifs.unshift({ text: 'later event', ts: Date.now() + 10 * 86400000, ok: true }); _eventNotifs.push({ text: 'older event', ts: 1000, ok: true }); _saveEventNotifs(); })()`);
await ev(`switchSidebarView('notifications')`); await sleep(300);
const order = await ev(`[...document.querySelectorAll('#notifications-list .notif-row:not(.unread) .simple-name')].map(e => e.textContent.replace(/^[✓✗] /, '').trim())`);
say('read rows newest first, deadlines among the events', Array.isArray(order) && order.indexOf('later event') < order.indexOf('lontano') && order.indexOf('lontano') < order.indexOf('older event'), JSON.stringify(order));
const bad = ok.filter(x => !x).length;
console.log(`\n${ok.length - bad}/${ok.length} passed`);
process.exit(bad ? 1 : 0);
