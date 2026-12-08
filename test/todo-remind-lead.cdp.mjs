// A ToDo reminder is at least 15 minutes from now (serekkr 09/12/2026): the picker greys the
// times before that and OK moves an earlier one up; the save refuses it with a message.
// Throwaway vault under /tmp, no session bus.
//
//   run: node test/todo-remind-lead.cdp.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = '/tmp/amelie-remindlead'; const VAULT = `${HOME}/vault`; const PORT = 9402;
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





// ── Reminder at least 15 min from now (serekkr 09/12/2026) ───────────────────
const run = (ms) => ev(`(() => {
  const loc = t => { const d = new Date(t), z = n => String(n).padStart(2,'0'); return d.getFullYear()+'-'+z(d.getMonth()+1)+'-'+z(d.getDate())+'T'+z(d.getHours())+':'+z(d.getMinutes()); };
  const f = _buildDateField('', null, { reminder: true, noPast: true }); document.body.appendChild(f.el);
  f.setValue(loc(Date.now() + ${ms})); f.open();
  const dis = [...f.el.querySelectorAll('.tp-item.past')].length;
  f.el.querySelector('.dp-ok').click();
  const v = new Date(f.getValue()).getTime(); f.el.remove();
  return { min: Math.round((v - Date.now()) / 60000), dis };
})()`);
let r = await run(5 * 60000);
say('a reminder in 5 min is moved to at least 15 min from now', r && r.min >= 14, JSON.stringify(r));
r = await run(-60 * 60000);
say('one in the past too', r && r.min >= 14, JSON.stringify(r));
r = await run(40 * 60000);
say('one in 40 min stays where it is', r && r.min >= 38 && r.min <= 40, JSON.stringify(r));
r = await run(16 * 60000);
// Near midnight (now+16 min is tomorrow) the picker shows tomorrow, where nothing is greyed: check only when it's still today.
if (new Date(Date.now() + 16 * 60000).getDate() === new Date().getDate()) say('times before the 15-min mark are greyed out', r && r.dis > 0, JSON.stringify(r));
else say('(after 23:44) tomorrow shown, nothing to grey — reminder still ≥15 min', r && r.min >= 14, JSON.stringify(r));
say('the message says 15 minutes', /15/.test(await ev(`window.i18n.t('todo.remind_past')`)));
// ── Due date: not in the past either (serekkr 10/12/2026) ──
const due = (ms) => ev(`(() => {
  const loc = t => { const d = new Date(t), z = n => String(n).padStart(2,'0'); return d.getFullYear()+'-'+z(d.getMonth()+1)+'-'+z(d.getDate())+'T'+z(d.getHours())+':'+z(d.getMinutes()); };
  const f = _buildDateField('', null, { noPast: true, leadMs: 0 }); document.body.appendChild(f.el);
  f.setValue(loc(Date.now() + ${ms})); f.open();
  f.el.querySelector('.dp-ok').click();
  const v = new Date(f.getValue()).getTime(); f.el.remove();
  return Math.round((v - Date.now()) / 60000);
})()`);
let d1 = await due(-26 * 3600e3);
say('a due date yesterday is moved to now or later', d1 != null && d1 >= -1 && d1 <= 6, String(d1));
d1 = await due(3 * 86400e3);
say('a due date in 3 days stays', d1 != null && Math.abs(d1 - 3 * 1440) <= 1, String(d1));
await ev(`(async () => { await showTodoView(); await new Promise(r => setTimeout(r, 600)); addTodo(); })()`); await sleep(1200);
const g = await ev(`(() => { const w = document.querySelector('#todo-add-row .todo-editor .dp-wrap'); w.querySelector('.dp-trigger, button').click(); const today = new Date().getDate(); const past = [...w.querySelectorAll('.dp-grid .dp-day.past')].filter(c => /^\\d+$/.test(c.textContent.trim()) && +c.textContent < today).length; return { today, past }; })()`);
say('the editor\'s due-date calendar greys the days before today', g && (g.today === 1 || g.past === g.today - 1), JSON.stringify(g));
// empty reminder picker (no day picked): choosing the current cutoff hour greys its earlier minutes, and the day becomes today
const e0 = await ev(`(() => { const f = _buildDateField('', null, { reminder: true, noPast: true }); document.body.appendChild(f.el); f.open(); const c = new Date(Date.now() + 15*60000);
  const hb = [...f.el.querySelectorAll('.tp-item')].find(b => +b.dataset.v === c.getHours() && b.closest('.tp-col, .tp-hours, div') && !b.disabled); if (hb) hb.click();
  const mins = [...f.el.querySelectorAll('.tp-item.past')].length; f.el.querySelector('.dp-ok').click(); const v = f.getValue(); f.el.remove();
  return { mins, cutM: c.getMinutes(), v, sameDay: c.getDate() === new Date().getDate() }; })()`);
say('empty reminder picker: picking the current hour greys the minutes before now+15, and OK keeps today', e0 && (!e0.sameDay || e0.cutM < 5 || (e0.mins > 0 && /T/.test(e0.v))), JSON.stringify(e0));
const bad = ok.filter(x => !x).length;
console.log(`\n${ok.length - bad}/${ok.length} passed`);
process.exit(bad ? 1 : 0);
